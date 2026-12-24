# DCC Buddy embedded assistant v1

See [web 0.1.6](embedded-assistant-0.1.6.md) for the shared preferences, native broker handoff and verification steps.

This Windows preview exposes a Personal Agent conversation for one registered DCC
process. Register the host with a running local DCC-MCP Gateway and set
`DCC_MCP_GATEWAY_PORT` to its port (default 9765). Install and sign in to Claude
Code for the preview's read-only CueMesh Studio runner.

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
Conversation data in this preview lives inside its grant. A broker restart
starts a new session scope.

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

The native host sends a JSON POST to that URL. For example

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

Obtain the full UUID of this registered process from the host's Core integration.
Use the same UUID, process ID and DCC type for every request. Bootstrap runs
off the host UI thread and connects without a confirmation dialog. The broker
verifies the socket's owning process and Windows user against the native
caller, and checks the supplied identity against the Core registration. On success,
`data` contains an opaque `grant` and an RFC 3339 `expiresAt`. The host retains the
grant in native memory and passes it in the `Authorization: Bearer <grant>`
header. Discard it on panel teardown or expired/unauthorized responses. The
embedded page receives only view state and the four conversation actions.

The response envelope is `{version:1,ok:true,data}` or
`{version:1,ok:false,error:{code,message}}`. Errors return an HTTP error status.
Use `status` without a grant to check a registration before connecting.

| Operation | Payload | Data |
| --- | --- | --- |
| `bootstrap` | `{}` | `{grant,expiresAt}` after native peer and registration verification |
| `status` | `{}` | `{state:"pairingRequired"}` or `{state:"ready",agentId,expiresAt}` |
| `getSnapshot` | `{sessionId?}` | Session list and, with a session ID, its messages and latest run |
| `open` | `{sessionId}` | Same snapshot as for a selected session |
| `create` | `{agentId:"dcc-assistant"}` | `{sessionId}` |
| `events` | `{sessionId,after?}` | `{sessionId,after,events}`, where `after` is the next cursor |
| `send` | `{sessionId,text,requestId}` | `{sessionId,runKey,status}` |
| `cancel` | `{sessionId,runKey}` | `{sessionId,runKey,status}` |
| `revoke` | `{}` | `{state:"revoked"}` |

Snapshots contain `agent` (`id`, `name`), `sessions` (`id`, `agent_id`,
`updated_at`), `sessionId` (nullable), `messages` (`id`, `role`, `content`,
`created_at`), `after`, and `runs`. The snapshot cursor and history use
CueMesh's replay ordering. Begin initial event polling at `-1` or resume from
the last cursor. Events carry `{seq,type,data}`. Use `prompt.delta` for text
updates, `prompt.queued`, `prompt.started`, `prompt.completed`, `prompt.failed`
and `prompt.cancelled` for run state, and `message.created` to refresh
history. Await or poll after cancel for the terminal receipt. The host supplies
a UUID as `requestId` and keeps that UUID on a retry of the same send.

The optional snapshot `composer` advertises the limits and scoped Skill
catalog for the shared input. `send` may include a `context` with
`referenceSessionIds`, `skillIds`, and `attachments`. Conversation references
resolve only inside the current grant. The available scene Skill uses the same
read-only Gateway allowlist. A turn may include one original PNG, JPEG, or WebP
reference up to 1 MiB; Desktop forwards it through CueMesh's session image
endpoint and supplies its ID to the run. Text files contribute bounded UTF-8
excerpts, matching the existing Workbench input behavior.

`gateway_unavailable` asks the operator to start or update the configured local
Gateway. `instance_unavailable` asks the host to confirm its registration.
`runtime_missing` means the Studio runner is unavailable. `runtime_incompatible`
means Desktop cannot initialize the supported isolated runtime. CueMesh sync,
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

Each issued grant lasts 30 minutes and is scoped to one live Core registration
and its own CueMesh session history. A new grant starts a new conversation list.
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

## Acceptance before default enablement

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
it with `cargo test --manifest-path src-tauri/Cargo.toml bound_dcc_run_completes_through_the_provider -- --ignored`.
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
`cargo test --manifest-path src-tauri/Cargo.toml --locked --lib embedded_assistant` on Windows to exercise the
packaged routes with a local fixture. The separate ignored provider test
requires an isolated registered editor and an explicitly configured runtime.
