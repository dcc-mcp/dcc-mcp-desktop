import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import React, { act } from 'react';
import { create } from 'react-test-renderer';

const require = createRequire(import.meta.url);

async function importBundle(entryPoint, plugins = []) {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    loader: { '.css': 'empty' },
    platform: 'node',
    format: 'esm',
    write: false,
    plugins,
    logLevel: 'silent',
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

function snapshot(overrides = {}) {
  return {
    schema_version: 1,
    revision: 4,
    published_at: '2026-12-01T03:00:00Z',
    context: { context_id: 'local:checkout-a', display_name: '本机 CueMesh', state: 'connected' },
    main_agent: { id: 'personal', name: 'Personal Agent', state: 'running', active_session_id: 'session-a' },
    recent_sessions: [
      { id: 'session-a', agent_id: 'personal', title: '当前建模任务', updated_at: '2026-12-01T02:58:00Z', state: 'running', subagent_count: 2 },
      { id: 'session-b', agent_id: 'personal', title: '材质整理', updated_at: '2026-12-01T01:00:00Z', state: 'completed', subagent_count: 0 },
    ],
    ...overrides,
  };
}

test('quick-panel snapshots reject cross-Agent data and discard late lower revisions', async () => {
  const contract = await importBundle('src/windows/tray/quickPanelContract.ts');
  const valid = snapshot({ private_debug_value: 'must not be copied' });
  assert.doesNotMatch(JSON.stringify(contract.parseQuickPanelSnapshot(valid)), /private_debug_value|must not be copied/);

  const active = snapshot();
  Object.assign(active.main_agent, { avatar: 'https://example.invalid/lead.png', skin: 'fold', activity: 'mcp' });
  const parsed = contract.parseQuickPanelSnapshot(active);
  assert.equal(parsed.main_agent.avatar, active.main_agent.avatar);
  assert.equal(parsed.main_agent.skin, 'fold');
  assert.equal(parsed.main_agent.activity, 'mcp');
  active.main_agent.activity = 'tool title';
  assert.equal(contract.parseQuickPanelSnapshot(active), null);
  active.main_agent.activity = 'idle';
  active.main_agent.skin = '../oops';
  assert.equal(contract.parseQuickPanelSnapshot(active), null);

  const crossAgent = snapshot();
  crossAgent.recent_sessions[1].agent_id = 'specialist';
  assert.equal(contract.parseQuickPanelSnapshot(crossAgent), null);

  const first = contract.applyQuickPanelSnapshot({ snapshot: null, revision: -1 }, snapshot({ revision: 8 }));
  assert.equal(first.accepted, true);
  const late = contract.applyQuickPanelSnapshot(first.cursor, snapshot({
    revision: 7,
    context: { context_id: 'local:checkout-b', display_name: '另一个网关', state: 'connected' },
  }));
  assert.equal(late.accepted, false);
  assert.equal(late.reason, 'stale');
  assert.equal(late.snapshot.context.context_id, 'local:checkout-a');

  const switched = contract.applyQuickPanelSnapshot(late.cursor, snapshot({
    revision: 9,
    context: { context_id: 'local:checkout-b', display_name: '另一个网关', state: 'connected' },
  }));
  assert.equal(switched.accepted, true);
  assert.equal(switched.snapshot.context.context_id, 'local:checkout-b');
});

function recentAgentsFixture() {
  return {
    name: 'recent-agents-fixture',
    setup(builder) {
      builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
        path: pathToFileURL(require.resolve(args.path)).href,
        external: true,
      }));
      builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'recent-agents' }));
      builder.onLoad({ filter: /.*/, namespace: 'recent-agents' }, () => ({
        loader: 'js',
        contents: `const Icon=()=>null; export {Icon as ChevronRight, Icon as CircleAlert, Icon as RefreshCw, Icon as UsersRound};`,
      }));
    },
  };
}

function textContent(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (node.children ?? []).map(textContent).join('');
}

test('recent Agent view keeps one main context and opens exact session rows', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const module = await importBundle('src/windows/tray/RecentAgents.tsx', [recentAgentsFixture()]);
    const openedAgents = [];
    const openedSessions = [];
    const data = snapshot();
    await act(async () => {
      renderer = create(React.createElement(module.RecentAgents, {
        snapshot: data,
        loading: false,
        error: null,
        onOpenAgent: (value) => openedAgents.push(value),
        onOpenSession: (value, session) => openedSessions.push({ value, session }),
        onRefresh() {},
      }));
    });

    assert.equal(renderer.root.findAll((node) => node.props.className === 'tray-agent-row').length, 1);
    assert.equal(renderer.root.findAll((node) => node.props.className === 'tray-session-row').length, 2);
    assert.equal(renderer.root.findByProps({ className: 'dc-persona-frame' }).props.src,
      '/branding/portraits/classic-thinking.webp');
    assert.match(textContent(renderer.root.findByProps({ 'aria-label': '最近的 Agent' })), /Personal Agent/);

    const main = renderer.root.findByProps({ className: 'tray-agent-row' });
    await act(async () => main.props.onClick());
    assert.equal(openedAgents[0].main_agent.active_session_id, 'session-a');

    const inactive = renderer.root.findAll((node) => node.props.className === 'tray-session-row')
      .find((node) => textContent(node).includes('材质整理'));
    await act(async () => inactive.props.onClick());
    assert.equal(openedSessions[0].session.id, 'session-b');
    assert.equal(openedSessions[0].value.context.context_id, 'local:checkout-a');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('tray consumes a sanitized snapshot and does not read CueMesh credentials itself', async () => {
  const source = await readFile('src/windows/tray/TrayApp.tsx', 'utf8');
  const client = await readFile('src/windows/tray/quickPanelClient.ts', 'utf8');
  const contract = await readFile('src/windows/tray/quickPanelContract.ts', 'utf8');
  assert.match(source, /QUICK_PANEL_SNAPSHOT_EVENT/);
  assert.match(source, /onFocusChanged/);
  assert.match(source, /instances/);
  assert.match(source, /topology/);
  assert.doesNotMatch(source, /cuemesh_discover|localStorage|token|baseUrl/i);
  assert.match(client, /OPEN_CUEMESH_LOCATION_COMMAND/);
  assert.match(client, /QUICK_PANEL_SNAPSHOT_REQUEST_EVENT/);
  assert.match(contract, /open_main_cuemesh_location/);
  assert.match(contract, /cuemesh:\/\/quick-panel-snapshot-request/);
});

test('main-window bridge validates context, Agent, and session ownership before navigating', async () => {
  const contract = await importBundle('src/windows/tray/quickPanelContract.ts');
  const valid = {
    kind: 'conversation',
    context_id: 'context-a',
    main_agent_id: 'personal',
    session_id: 'session-a',
  };
  assert.deepEqual(contract.parseCueMeshOpenLocation(valid), valid);
  assert.equal(contract.parseCueMeshOpenLocation({ ...valid, session_id: '' }), null);
  assert.equal(contract.parseCueMeshOpenLocation({ ...valid, session_id: ' session-a' }), null);
  assert.equal(contract.parseCueMeshOpenLocation({ kind: 'settings', section: 'unknown' }), null);
  assert.deepEqual(contract.parseCueMeshOpenLocation({ kind: 'settings', section: 'connectors' }), {
    kind: 'settings',
    section: 'connectors',
  });

  const [cueMesh, gateway, rustCommands, rustMain] = await Promise.all([
    readFile('src/windows/main/CueMeshView.tsx', 'utf8'),
    readFile('src/windows/main/GatewayCenterPrototype.tsx', 'utf8'),
    readFile('src-tauri/src/commands.rs', 'utf8'),
    readFile('src-tauri/src/main.rs', 'utf8'),
  ]);
  assert.match(cueMesh, /emitTo\('tray', QUICK_PANEL_SNAPSHOT_EVENT/);
  assert.match(cueMesh, /location\.context_id !== quickPanelContextRef\.current\?\.id/);
  assert.match(cueMesh, /target\.agent_id !== mainAgent\.id/);
  assert.match(cueMesh, /knownSubagentSessionIds\.has\(target\.id\)/);
  assert.match(gateway, /CUEMESH_OPEN_LOCATION_EVENT/);
  assert.match(gateway, /quickPanelLocation=/);
  assert.match(rustCommands, /pub fn open_main_cuemesh_location/);
  assert.match(rustCommands, /app\.emit_to\("main"/);
  assert.match(rustMain, /commands::open_main_cuemesh_location/);
});
