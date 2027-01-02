import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const read = async (relative) => readFile(path.join(root, relative), 'utf8');

test('external sidecars are declared in the Tauri bundle', async () => {
  const config = JSON.parse(await read('src-tauri/tauri.conf.json'));
  assert.deepEqual(config.bundle.externalBin, [
    'binaries/dcc-mcp-server',
    'binaries/dccmcp',
    'binaries/agent-buddy-daemon',
    'binaries/dcc-cua',
    'binaries/dcc-voice-bridge',
    'binaries/magpie-cli',
  ]);
  assert.match(config.app.security.csp, /ws:\/\/127\.0\.0\.1:\*/);
  assert.match(config.app.security.csp, /ws:\/\/localhost:\*/);
});

test('configured target triples map to independently pinned releases', async () => {
  const config = JSON.parse(await read('config/sidecars.json'));
  assert.deepEqual(config.binaries.map(b => [b.name, b.repository]), [
    ['dcc-mcp-server', 'dcc-mcp/dcc-mcp-core'],
    ['dccmcp', 'dcc-mcp/dcc-mcp-cli'],
    ['agent-buddy-daemon', 'dcc-mcp/agent-buddy'],
    ['dcc-cua', 'dcc-mcp/dcc-cua'],
    ['magpie-cli', 'yetone/magpie-releases'],
  ]);
  const expected = [
    'x86_64-pc-windows-msvc',
    'aarch64-apple-darwin',
    'x86_64-apple-darwin',
    'x86_64-unknown-linux-gnu',
  ];
  for (const binary of config.binaries) {
    assert.match(binary.releaseTag, /^v\d+\.\d+\.\d+$/);
    assert.deepEqual(Object.keys(binary.targets), expected);
    for (const descriptor of Object.values(binary.targets)) {
      assert.match(descriptor.sha256, /^[0-9a-f]{64}$/);
    }
  }
});

test('frontend no longer contains mock gateway traffic', async () => {
  const store = await read('src/stores/useGatewayStore.ts');
  assert.doesNotMatch(store, /mock_|startMockEvents/);
});

test('external console and OpenAPI explorer use the real gateway contract', async () => {
  const externalPage = await read('external.html');
  const externalApp = await read('src/windows/external/ExternalGatewayApp.tsx');
  const explorer = await read('src/windows/main/OpenApiExplorerView.tsx');
  const client = await read('src/api/gatewayClient.ts');
  assert.match(externalPage, /src\/external\.tsx/);
  assert.match(externalApp, /getOpenApi/);
  assert.match(externalApp, /getInstances/);
  assert.match(client, /\/v1\/openapi\.json/);
  assert.match(explorer, /\/docs/);
});

test('gateway reuse requires a matching public identity and registry row', async () => {
  const sidecar = await read('src-tauri/src/sidecar.rs');
  const types = await read('src/types/gateway.ts');
  const store = await read('src/stores/useGatewayStore.ts');
  const route = await read('src/api/gatewayRoute.ts');
  const gatewayUi = await read('src/windows/main/GatewayCenterPrototype.tsx');
  const dccUi = await read('src/windows/main/DccInventoryView.tsx');

  assert.match(sidecar, /\/admin\/api\/health/);
  assert.match(sidecar, /\/v1\/debug\/health/);
  assert.match(sidecar, /services\.json/);
  assert.match(sidecar, /row\.pid == Some\(identity\.pid\)/);
  assert.match(sidecar, /row\.instance_id == identity\.instance_id/);
  assert.match(sidecar, /GatewayRegistryState::Confirmed/);
  assert.match(types, /state: GatewayRegistryState/);
  assert.match(types, /verified: boolean/);
  assert.match(types, /GatewayDataScope/);
  assert.match(store, /new GatewayClient\(\{ baseUrl: gatewayUrl \}\)/);
  assert.match(store, /client\.getInstances\(\)/);
  assert.match(store, /gateway_scope: scope/);
  assert.match(store, /external_unverified/);
  assert.match(route, /Remote gateway URLs must use HTTPS/);
  assert.match(gatewayUi, /外部网关可用，但注册目录不一致/);
  assert.match(gatewayUi, /Desktop 不会把它的实例或调用冒充当前注册目录的数据/);
  assert.match(gatewayUi, /Desktop 不会终止、覆盖或接管该网关/);
  assert.match(gatewayUi, /gatewayUrl=\{gatewayUrl\}/);
  assert.match(dccUi, /外部实例 · 注册目录未核验或与本地配置不一致/);
});

test('desktop hosts the gateway, control plane, and marketplace in-process via dcc-mcp-sdk by default', async () => {
  const cargoToml = await read('src-tauri/Cargo.toml');
  const sidecar = await read('src-tauri/src/sidecar.rs');
  const commands = await read('src-tauri/src/commands.rs');
  const marketplace = await read('src-tauri/src/provisioner/marketplace.rs');

  assert.match(cargoToml, /dcc-mcp-sdk\s*=/);
  assert.match(cargoToml, /agent-buddy-protocol\s*=/);
  assert.match(cargoToml, /agent-buddy-client\s*=/);
  assert.match(sidecar, /DCC_MCP_DESKTOP_GATEWAY_MODE/);
  assert.match(sidecar, /GatewayLaunchMode::InProcess/);
  assert.match(sidecar, /BUDDY_SIDECAR/);
  assert.match(commands, /dcc_mcp_sdk::control_plane::DccControlPlane/);
  assert.match(commands, /pub async fn get_buddy_status/);
  assert.match(commands, /pub async fn query_buddy_snapshot/);
  assert.match(marketplace, /dcc_mcp_sdk::marketplace/);
  assert.doesNotMatch(marketplace, /run_cli/);
});

test('desktop integrates sidecarkit 0.3.0 for single-instance takeover, ProcessTreeGuard, and unified 4-step exit', async () => {
  const cargoToml = await read('src-tauri/Cargo.toml');
  const mainRs = await read('src-tauri/src/main.rs');
  const desktopLifecycle = await read('src-tauri/src/desktop_lifecycle.rs');
  const sidecarLifecycle = await read('src-tauri/src/sidecar/lifecycle.rs');
  const commandsRs = await read('src-tauri/src/commands.rs');
  const trayRs = await read('src-tauri/src/tray.rs');
  const exitPromptTsx = await read('src/components/shell/DesktopExitPrompt.tsx');

  assert.match(cargoToml, /sidecarkit\s*=\s*"0\.3\.0"/);
  assert.doesNotMatch(cargoToml, /tauri-plugin-single-instance/);
  assert.match(mainRs, /desktop_lifecycle::bootstrap_single_instance/);
  assert.match(desktopLifecycle, /SidecarRuntime::start_with_wakeup/);
  assert.match(desktopLifecycle, /ManagedSidecarGroup/);
  assert.match(desktopLifecycle, /destroy_embedded_browser/);
  assert.match(desktopLifecycle, /release_instance_lock/);
  assert.match(sidecarLifecycle, /ProcessTreeGuard/);
  assert.match(commandsRs, /perform_graceful_app_exit/);
  assert.match(trayRs, /perform_graceful_app_exit/);
  assert.match(exitPromptTsx, /彻底退出并关闭托管服务/);
});

// The companion CLI may return success without delivering a frame. Keep the
// smoke gate ordered by actual channel readiness and exact HTTP readback.
test('companion smoke establishes IPC before one emission and requires the busy session receipt', async () => {
  const smoke = await read('scripts/ci/smoke-sidecars.mjs');
  const stage = smoke.slice(smoke.indexOf('// 4. 1-to-1:'), smoke.indexOf('// 5. 1-to-1:'));
  const http = stage.indexOf('const initialSnap = await waitForJson(');
  const ipc = stage.indexOf('await waitForBuddyStatus(');
  const emit = stage.indexOf("'emit',");
  const receipt = stage.indexOf('const updatedSnap = await waitForJson(');
  assert.ok(http >= 0 && http < ipc && ipc < emit && emit < receipt, 'HTTP and IPC must precede emission and receipt');
  assert.equal([...stage.matchAll(/'emit',/g)].length, 1, 'no blind repeated emission');
  assert.match(stage, /buddySession = `packaged-1to1-session-\$\{process\.pid\}-\$\{buddyPort\}`/);
  assert.match(stage, /body\.sessions\.some\(\(session\) => session\.session === buddySession && session\.status === 'busy'\)/);
});
