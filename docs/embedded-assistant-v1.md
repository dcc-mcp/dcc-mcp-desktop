# DCC Buddy embedded assistant v1

This is the Windows native contract for [Desktop #32](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/32).
See [web 0.1.6](embedded-assistant-0.1.6.md) for the shared preferences and broker handoff.

This Windows preview exposes a Personal Agent conversation for one registered DCC
process. Register the host with a running local DCC-MCP Gateway and set
`DCC_MCP_GATEWAY_PORT` to its port (default 9765). Install and sign in to Claude
Code for the preview's read-only CueMesh Studio runner.

## What is actually pinned

| Consumer | Source and boundary |
| --- | --- |
| [Desktop v0.1.18](https://github.com/dcc-mcp/dcc-mcp-desktop/blob/v0.1.18/docs/assistant-build-pin.json) and this checkout | The [build record](assistant-build-pin.json) and [public asset inventory](../src-tauri/src/embedded_assistant/preview-current.json) identify a staged main build from [CI run 51216754418](https://github.com/dcc-mcp/dcc-assistant/actions/runs/51216754418), commit `a2e8340c957df5700e5bf29a17ae6cdba9dd6208`, Agent UI 0.7.0. The opt-in preview loads the ZIP. The main workbench uses shared conversation sources. |
| [Host SDK integration lock](https://github.com/dcc-mcp/dcc-assistant-host/blob/40a225c213aeeab5d512e4bcbf4cd822838c64cb/integration-lock.json) | The 0.1.6 workspace variant and [LINKED reader](https://github.com/dcc-mcp/dcc-assistant-host/blob/40a225c213aeeab5d512e4bcbf4cd822838c64cb/src/dcc_assistant_host/motion_archive.py) select the same archive. The stock SDK wheel still pins 0.1.0. Use the [workspace build](https://github.com/dcc-mcp/dcc-assistant-host/blob/40a225c213aeeab5d512e4bcbf4cd822838c64cb/docs/build.md#build-the-unified-agent-ui) and its matching adapters. A standalone host entry point does not establish package parity. |
| [Native dependencies](../src-tauri/Cargo.toml) | The broker uses CueMesh 0.17.0 at `b045a0f7b375b9b7b7822c80c59e0b3366cd63a9` and Core v0.22.6 at `18df7eda1ec40bf37ebe65e0f862aec99cf4102b`. Check the deployed Gateway registration and runtime responses independently. |

Use `dcc-assistant-web-0.1.6.zip`, **19,887,579 bytes**, SHA-256
`a2ac5e8b8977a4d7b725f7b0d23a842dea64330e5878e9e6d2276ee7c07ee3b1`.
The inner ZIP has 112 files and expands to 21,773,274 bytes. Desktop serves
105 verified public files. The outer Actions download has its own digest.
Another ZIP has the same version. Never select by filename or version alone.

## Authority boundaries

- The [workbench client](../src/api/cuemeshClient.ts) uses the configured CueMesh session, admission, event and approval APIs. Its privileged Tauri commands stay in Desktop.
- [Mobile pairing](../src/api/artifactsClient.ts) uses `/api/v1/web-auth/pair` and the mobile session cookie. It cannot authorize a DCC process.
- The [native Host SDK](https://github.com/dcc-mcp/dcc-assistant-host/blob/40a225c213aeeab5d512e4bcbf4cd822838c64cb/src/dcc_assistant_host/desktop.py) holds the short-lived grant. The [shared frontend](https://github.com/dcc-mcp/dcc-assistant/blob/a2e8340c957df5700e5bf29a17ae6cdba9dd6208/docs/embedded-hosts.md) sees public state and typed intents. The [Desktop preview](../src-tauri/src/embedded_assistant/preview.rs) dispatches internally for an explicitly selected registration, rejects native invoke and serves the verified document through a restricted local scheme.
- No provider credential, owner token, private Gateway route or grant belongs in URLs, message text, WebView storage, static assets, diagnostics or a page bridge. Protect the local profile directory. The descriptor is discovery information and cannot authenticate its reader. The native process and same Windows user are the local trust boundary.

## Choose the broker owner

The shared CueMesh service and the Assistant broker have separate roles.
DCC Buddy checks the CLI discovery record and adopts a verified local
service, including one on a dynamic port. It acquires the CLI's service
lock before it initializes an embedded service. An adopted service
survives Desktop exit and retains control over its LAN binding.

By default the shared service publishes in `~/.cuemesh/run`. DCC Buddy keeps
its own existing data under `~/.dcc-buddy/cuemesh`. An explicit
`CUEMESH_HOME` selects the data and discovery root for an isolated profile.
If that profile is busy or requires credentials, use its owner or supply
the appropriate credential. Desktop does not fall back to another profile.

The broker binds a private Studio runtime to each grant. This temporary
listener has no shared discovery record. A grant never hands its gateway
authority or private conversation to the shared service.

The Windows client starts the local native broker automatically. Use
`DCC_BUDDY_EMBEDDED_ASSISTANT=0` to opt out. An isolated Desktop test process
must set `DCC_BUDDY_EMBEDDED_ASSISTANT=1` explicitly. A standalone
DCC installation can run the same broker without opening the Desktop UI.
Build the Windows service from the Desktop checkout.

```powershell
vx cargo build --manifest-path src-tauri/Cargo.toml --release --features assistant-service --bin dcc-buddy-service
```

Run `dcc-buddy-service.exe` with the same `CUEMESH_HOME` and Gateway port as the
native client. The service starts no workspace, tray, preview window or DCC.
It exits after two minutes without successful native requests. A supervisor may
also supply `--watch-pid PID` to end the service when that owner exits. Use the
default idle lifetime when several DCCs share a profile.

Both owners hold an exclusive file lock in the profile's `run` directory.
An additional standalone launch yields to the current owner, including an older Desktop
listener already bound at the published address. A running Desktop keeps its
preview and checks for an ownership handoff every two seconds. If a standalone
service exits or idles out, Desktop publishes its own endpoint. Waiting never
launches a DCC or submits a pending tool call. On shutdown the owner removes
only its own descriptor. A stale closed endpoint can be replaced. Changing
the owner requires a fresh native grant for the original DCC registration.
The live session list belongs to the grant. A broker restart starts a new
session scope. The separate bounded records described below can outlive it.

When running alongside an installed Desktop, launch the preview with
`DCC_MCP_DESKTOP_ISOLATED=1`. An isolated Windows process uses its own temporary
WebView2 profiles for Desktop and embedded browsing, ignoring inherited
WebView2 user-data directory overrides.

## Native transport

The host reads the credential-free descriptor at
`%USERPROFILE%\.dcc-buddy\cuemesh\run\assistant-v1.json`. If `CUEMESH_HOME` is
set, use its `run` directory. The descriptor is
`{"version":1,"endpoint":"http://127.0.0.1:<port>/assistant/v1"}`. An absent or
stale descriptor allows an opted-in client to start its packaged service. Verify
the exact version, literal loopback host and route. Use a direct connection with
redirects and proxies disabled. Treat the descriptor as discovery only.

The originating native process sends a UTF-8 JSON POST to that exact URL,
with one matching `Host: 127.0.0.1:<port>` and one `Content-Type: application/json`.
The maximum request body is 2 MiB. Do not send `Origin`, `Cookie`,
`Sec-Fetch-Site`, a query or bootstrap authorization. A typical first request is

```json
{
  "version": 1,
  "operation": "bootstrap",
  "instance": {
    "dccType": "maya",
    "instanceId": "a4832e3a-01fd-4133-8e22-b7f589d75259",
    "pid": 21784
  },
  "payload": {}
}
```

1. Obtain the full nonzero UUID and DCC type from the host's Core integration. Use the originating editor PID, never the renderer, sidecar or foreground window. Keep this tuple unchanged for every operation. The SDK uses the current process ID. Run the exchange off the UI thread.
2. Optionally send `status` with an empty payload and no authorization. `pairingRequired` confirms a registered peer only. The SDK can bootstrap directly on its first read. A malformed or duplicate authorization header is rejected.
3. On **every** native call Desktop checks the exact established IPv4 loopback socket in the Windows owner table and compares the process token SID to its own. Bootstrap requires exactly one live `GET /v1/instances` match by full UUID, DCC type, host PID and expected short ID. Available and busy are accepted. Conflicting host PIDs, stale entries and nonlocal MCP or discovery routes are rejected. A legacy in-process registration may supply only its service PID. A declared sidecar cannot use its PID as a substitute for a missing host binding.
4. Before issuing a grant Desktop checks the registration again, starts a private in-memory Studio runtime, verifies authenticated `GET /api/v1/runtime` (local CueMesh, API v1) and `GET /api/v1/runtimes` (one configured, available `dcc-assistant` ACP command using `claude-cli`), then rechecks the same launch. Authorized `status` repeats both readiness reads. This checks compatibility and executable availability. Login, CLI flag support and successful provider execution still require a real turn.
5. A successful bootstrap returns `data.grant` (64 lowercase hex characters), RFC 3339 `expiresAt` and `handoffVersion: 1`. Retain the opaque grant only in native memory. Supply exactly one `Authorization: Bearer <grant>` header thereafter. Recheck descriptor identity before use. On replacement, PID change, expiry or authorization loss, clear the old grant and selections. Never forward the old bearer to a new listener, even on a reused port.
6. On panel teardown cancel any owned recording, send `revoke` with the original identity and an empty object if still connected, and discard the grant even if the response is lost. Revocation works after Gateway unregistration. Closing one panel never requests shutdown of Core, shared CueMesh, Desktop or another grant. Headless MCP automation can continue without this listener or any panel.

The response envelope is `{version:1,ok:true,data}` or
`{version:1,ok:false,error:{code,message}}`. Errors return an HTTP error status.
Successful native replies are HTTP 200. Broker replies use `Cache-Control: no-store`.
Check the response version and envelope before reading data. Treat transport
errors and malformed replies as unconfirmed. The SDK limits replies to 4 MiB.

| Operation | Payload | Data |
| --- | --- | --- |
| `bootstrap` | `{}` | `{grant,expiresAt,handoffVersion}` after native peer, registration and runtime verification |
| `status` | `{}` | `{state:"pairingRequired"}` or `{state:"ready",agentId,expiresAt}` |
| `getSnapshot` | `{sessionId?}` | Session list and, with a session ID, its messages and latest run |
| `open` | `{sessionId}` | Same snapshot as for a selected session |
| `create` | `{agentId:"dcc-assistant"}` | `{sessionId}` |
| `events` | `{sessionId,after?}` | `{sessionId,after,events}`, where `after` is the next cursor |
| `send` | `{sessionId,text,requestId}` | `{sessionId,runKey,status}` |
| `cancel` | `{sessionId,runKey}` | `{sessionId,runKey,status}` |
| `revoke` | `{}` | `{state:"revoked"}` |

The default read path uses `getSnapshot`. The SDK maps `openSession` to `open`
and `createSession` to `create`. Keep optional capabilities separate. The
broker also recognizes `postRunInput`, `selectModel`, `chooseWorkspace`,
`clearWorkspace`, `dictation`, `searchContexts` and `readContext`. They do not
provide generic HTTP, shell or approval access. Supply `handoffVersion: 1` on
snapshot selection only after negotiation. See [handoffs](embedded-assistant-handoffs.md).

Snapshots contain `agent` (`id`, `name`), `sessions` (`id`, `agent_id`,
`updated_at`), `sessionId` (nullable), `messages` (`id`, `role`, `content`,
`created_at`), `after`, and `runs`. The snapshot cursor and history use
CueMesh's replay ordering. Begin initial event polling at `-1` or resume from
the last cursor. Events carry `{seq,type,data}`. Use `prompt.delta` for text
updates, `prompt.queued`, `prompt.started`, `prompt.completed`, `prompt.failed`
and `prompt.cancelled` for run state, and `message.created` to refresh
history. For a harmless turn, create a session, open its snapshot, send
`{"sessionId":"<selected>","text":"Describe this test instance.","requestId":"d923af47-73a4-4cd7-a8e4-0aa4b3778bd5"}`,
then poll `events` for the returned run key. Use a new UUID per intentional
send. Never automatically replay an interrupted write. An explicit retry of
the identical send under the same grant and session must retain its UUID.
Changing the text or context under that UUID conflicts.

Cancel only with the selected session and returned run key. An accepted
`cancel_requested` is pending. Check the terminal event or snapshot.
The broker verifies prompt kind, agent, session, run identity and status
before publishing a receipt. An inconsistent admission stays unconfirmed
and cannot authorize cancellation of another run.

The optional snapshot `composer` advertises the limits and scoped Skill
catalog for the shared input. `send` may include a `context` with
`referenceSessionIds`, `skillIds`, and `attachments`. Conversation references
resolve only inside the current grant. The available scene Skill uses the same
read-only Gateway allowlist. A turn may include one original PNG, JPEG, or WebP
reference up to 1 MiB; Desktop forwards it through CueMesh's session image
endpoint and supplies its ID to the run. Text files contribute bounded UTF-8
excerpts, matching the existing Workbench input behavior.

`upgrade_required` asks the operator to match Desktop and Host SDK contract
versions. `unauthorized` or `grant_expired` requires a fresh native connection.
`gateway_unavailable` asks the operator to start or update the configured local
Gateway. `instance_unavailable` asks the host to confirm its registration.
`runtime_missing` means the Studio runner is unavailable. `runtime_incompatible`
means Desktop cannot verify the supported isolated runtime or its response.
Update DCC Buddy and check the local profile before reconnecting. A failed
turn with `invalid_cli_option` calls for a compatible Claude Code installation.
The SDK revision above handles rejected HTTP status codes and can show a
generic failure. Detailed recovery text is available on the native error
envelope. CueMesh sync,
relay, and a shared `CUEMESH_PERSONAL_DIR` are outside this preview. The runtime
checks Claude Code availability at bootstrap. Sign-in and provider errors can
still surface as failed runs.
On Windows the embedded runtime resolves the Claude npm shim to the package's
native executable or Node entry point before passing structured arguments.

## Scope and lifecycle

The gateway compares the registered port, MCP URL and discovery URL with the
original grant. These addresses can use different ports. A change to any of
them returns `instance_unavailable` while the registration differs. This also
applies to cancellation. An unconfirmed cancellation must not be reported as a
stopped run. Check the original instance before retrying any operation.

Each issued grant lasts up to 30 minutes and is scoped to one live Core
registration and its own CueMesh session history. A new grant starts a new
conversation list. The broker permits eight grants, 16 sessions per grant and
128 distinct send keys per session. The private CueMesh context index at
`CUEMESH_HOME/context/embedded-v1.sqlite3` may retain message excerpts,
terminal runs and tool records under a server-selected registration partition.
Revocation ends access via that grant. It does not erase indexed records or
authorize a new grant to resume the previous live session.
Revoke when the panel closes. Expiry and revoke end the isolated runtime and
disable its DCC connection. Desktop's shared CueMesh and Core services continue
running. The listener rejects WebView origins, cookies and URL query parameters.
CueMesh's internal owner credential stays behind the Desktop boundary.

The broker recognizes Maya, Houdini, 3ds Max, Unreal and Blender. Each host has
an explicit scene or level skill and read-only tool profile. A native host
still needs its own instance registration and an installed Assistant panel.
An instance inspection uses the bound host's scene tool and preserves the Core
instance receipt when projecting MCP structured content for CueMesh Studio.
The Studio run supplies only read-only
instance, skill and scene-object tools. Their internal adapter verifies the Core
registration again before dispatch and uses the complete UUID with Gateway
search, skill loading and tool calls. It rejects missing or changed registration
and receipts for any other instance. Scene changes continue to require the
existing trusted approval flow. This contract has no scene approval method.

## Offline verification and release gate

Use a trusted checkout of the [Host SDK revision](https://github.com/dcc-mcp/dcc-assistant-host/tree/40a225c213aeeab5d512e4bcbf4cd822838c64cb)
and a verified copy of the inner ZIP. Run from the Desktop root on Windows.
The paths below assume the checkout is adjacent and the archive is under
`release-input`. The probe imports Python from that checkout. Use an isolated
test shell and a disposable `CUEMESH_HOME`. On a library-only checkout without
staged Tauri sidecars, set `$env:TAURI_CONFIG = '{"bundle":{"externalBin":[]}}'`
in that shell only. Never use that override for packaging.

```powershell
$env:DCC_BUDDY_ASSISTANT_HOST_SOURCE = (Resolve-Path ../dcc-assistant-host).Path
$env:DCC_BUDDY_ASSISTANT_PREVIEW_ZIP = (Resolve-Path release-input/dcc-assistant-web-0.1.6.zip).Path
$env:DCC_BUDDY_ASSISTANT_TEST_PYTHON = (vx python -I -B -c 'import sys; print(sys.executable)' | Select-Object -First 1)
vx just test-assistant-web
vx cargo test --manifest-path src-tauri/Cargo.toml --locked --lib host_tokens_and_conversations_are_isolated_and_native_only
vx cargo test --manifest-path src-tauri/Cargo.toml --locked --lib preview_serves_the_pinned_mount_and_uses_the_native_broker
vx cargo test --manifest-path src-tauri/Cargo.toml --locked --lib pinned_host_sdk_and_desktop_exchange_one_unscheduled_turn -- --ignored
```

The [cross-process test](../scripts/tests/embedded_assistant_host_probe.py)
uses the Host SDK's ZIP reader and Desktop's native verifier on the same bytes.
The actual Python process is registered in a synthetic Gateway. Its SDK reads
the isolated descriptor, bootstraps, creates, sends, observes, cancels and
revokes through the Windows peer check and real CueMesh HTTP routes. The
fixture supplies declared runner availability and disables provider execution
and model discovery. The preview test verifies the served public assets.
Neither check renders the web app or authenticates a provider.

On 2026-12-27 both verifiers accepted the archive above on Windows. The
Host SDK transport modules and integration lock came from `40a225c2`.
The test observed one queued prompt and one cancellation at attempt zero.
CueMesh writes the first user message when it prepares an attempt, so the
queue-only check uses the submitted session title and matching run events.
It does not manufacture transcript content. The paired registration test
separately exercised two full UUIDs sharing a short ID, rejected a stale
target and a foreign session, then revoked one grant while the other stayed ready.

### Required installed-candidate replay

The existing normal Windows listener remains separate from preview opt-in.
Keep the shared frontend cutover gated. For an isolated Windows candidate set
`DCC_MCP_DESKTOP_ISOLATED=1`, `DCC_BUDDY_EMBEDDED_ASSISTANT=1`, the ZIP above,
`DCC_BUDDY_ASSISTANT_PREVIEW_DCC_TYPE`, `DCC_BUDDY_ASSISTANT_PREVIEW_INSTANCE_ID`
and `DCC_BUDDY_ASSISTANT_PREVIEW_PID` to the exact registered test target.
Use the same isolated profile and Gateway port for Desktop and the installed
host kit. Confirm which process owns discovery. Record candidate and SDK
revisions, archive digest, instance receipts, run transitions and teardown.
Bind DCC-CUA to each authorized window and capture continuous StageCut video
of the trigger, progress and result. Never record credentials.

Use the same released or staged frontend package in Desktop and the embedded
host. Pair a Maya panel, submit a read-only query about its registered instance,
verify streamed events and cancel a running turn. Repeat with two Maya instances,
change focus, and confirm the tool receipts remain tied to their original UUIDs.
Close one panel and verify its grant is unusable and the other panel stays
connected. Unregister a target and check that calls fail closed. Repeat with
Desktop stopped and with Claude Code unavailable to verify the readiness states.

The opt-in `bound_dcc_run_completes_through_the_provider` test uses a real
registered Maya, Houdini, 3ds Max, or Unreal instance and the local Claude runtime. Set
`DCC_ASSISTANT_SMOKE_GATEWAY_PORT`, `DCC_ASSISTANT_SMOKE_HOST_PID` and
`DCC_ASSISTANT_SMOKE_INSTANCE_ID` to the exact isolated test registration. Run
it with `vx cargo test --manifest-path src-tauri/Cargo.toml --locked --lib bound_dcc_run_completes_through_the_provider -- --ignored`.
Set `DCC_ASSISTANT_SMOKE_HOST_TYPE` to `maya`, `houdini`, `3dsmax`, or `unreal`.
Maya requires a completed run and a successful `list_scene_objects` event
matching that instance. The other hosts require a receipt from the bound
registration and use `DCC_ASSISTANT_SMOKE_EXPECTED_COUNT` to check the node
or Actor count. Set
`DCC_ASSISTANT_SMOKE_EXPECTED_SCENE` to check the reply's scene or level name.
Native panel and focus checks have their own evidence.

See the [host acceptance record](embedded-assistant-host-acceptance.md) for the
last observed results and remaining checks.

## Optional activity metadata

The receiver can render live tool state through the existing version 1 read
and event operations. A run receipt includes `attempt` when the server
reports a nonnegative safe counter. The cursor advances even across filtered
events. Accumulate only the selected session, latest run and current attempt.
Wait until the cursor reaches the snapshot watermark before presenting calls.
A new attempt clears previous text, approvals and live operations.

| Event | Public presentation |
| --- | --- |
| `prompt.tool.started` | Require `status=running`. Use `toolId` to track a single call. |
| `prompt.tool.updated` | Update an already open call. Sparse progress preserves its classification. |
| `prompt.tool.completed`, `.failed` or `.cancelled` | Retire only the matching call, including completions with a failed status. |
| `prompt.approval.requested` or `.resolved` | Track `approvalId`. Stop showing work during approval. Resolution alone cannot start a call. |
| `prompt.retry_wait` or `prompt.cancel_requested` | Stop displaying active tools. A cancelled run cannot celebrate. |

Tool classification is limited to `toolTransport=mcp` with `kind=mcp` or
`cua`, and `toolTransport=native` with `kind=webSearch`, `fileChange` or
`commandExecution`. Missing or inconsistent pairs cannot display a working
pet. The new correlation IDs are opaque and scoped to the conversation,
run and attempt. Raw provider IDs, names, titles, arguments, results and
approval options stay outside these new events. They carry no capabilities.
The existing verified `dcc.mcp.tool` receipt is a separate result record.

## Local preview bundles

The optional preview keeps its original pinned 2 MiB path. It also accepts
exactly the reviewed [motion bundle](../src-tauri/src/embedded_assistant/preview-motion.json).
The embedded manifest identifies the source revision, archive length and
SHA-256, the stylesheet and every served file. A different ZIP of the same
name, length or version is rejected. Verification runs before opening the
archive. The native preview serves only the pinned local entries, with no
additional navigation or invoke permission.

Set `DCC_BUDDY_ASSISTANT_PREVIEW_ZIP` to the verified ZIP path when running
`vx cargo test --manifest-path src-tauri/Cargo.toml --locked --lib embedded_assistant` on Windows to exercise the
packaged routes with a local fixture. The separate ignored provider test
requires an isolated registered editor and an explicitly configured runtime.
