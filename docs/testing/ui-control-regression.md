# DCC-CUA regression loop

Desktop UI automation uses the project-owned DCC-CUA task authorization route.
The test runner must attest the exact runtime, PID, and HWND before the first
observation. A generic Computer Use provider is not an allowed substitute.

## Desktop release smoke

1. Start the release executable.
2. Read the exact process ID and native window handle.
3. Report `provider=dcc-cua runtime=<version> pid=<pid> hwnd=<hwnd>`.
4. Start a bounded semantic or pixels-only task for the exact HWND.
5. Capture a fresh snapshot and verify the following states.

- Desktop title and DCC-MCP brand mark are visible.
- Gateway status is `ready` or the offline state is explicit.
- Agent, Connectors, OpenAPI, DCC inventory, and route navigation render.
- DCC icons are image resources rather than initials.
- MCP-only profiles show tool-route state and disable the chat composer.
- The OpenAPI page reports the live `/v1/openapi.json` contract.
- Native minimize changes the Windows target state and restore returns the same HWND.
- The External Console build is reachable through the configured gateway URL.

6. Verify every action with a fresh post-action observation.
7. Stop the task and verify session cleanup.

## Registered DCC UI smoke

When a real DCC instance is available, set `DCC_MCP_UI_INSTANCE_ID` and run:

```powershell
vx just test-ui-control
```

The script uses `dcc-mcp-cli ui-control snapshot` and `stop` with one exact
instance and one session ID. It is read-only and does not click or edit the
DCC. Add a bounded `act` step only for a named, reversible control with a
fresh snapshot and an independently verified post-state.

## Failure evidence

Record the runtime version, exact PID/HWND or DCC instance ID, last snapshot
ID, failed capability or action, and cleanup result. Do not publish local
paths, usernames, tokens, or unrelated window titles.

## Isolated Desktop observation

An isolated unbundled QA executable using a unique application identifier and
an isolated CueMesh candidate was observed with DCC-CUA 1.22.0 on an exact
test-owned window. The snapshot showed the primary Agent, composer, model and
voice entry points, and the instance and marketplace navigation. This was a
read-only observation: model selection, streaming, cancellation, authentication,
and microphone input were not exercised in the window.

The observation task was stopped cleanly. During test cleanup, forcibly
terminating the exact QA Desktop left its test-owned gateway process alive;
its executable path and parent identity were checked and only that gateway
was then stopped. This is evidence for the forced-parent-termination case,
not for normal Desktop exit or any existing user process. Investigate owned
sidecar lifetime on abnormal termination before claiming crash cleanup.

After the Desktop lifecycle change, `vx just test-desktop-crash-sidecar
<isolated-desktop> <isolated-cuemesh> <isolated-id>` passed against a rebuilt
unbundled QA executable. The test uses retained Windows process handles and
verified executable paths: forced Desktop termination released its owned
gateway, while an unrelated test process remained alive. The same test failed
against the prior QA executable. Normal Desktop exit and existing external
gateways still require their own acceptance evidence. The shell plugin does not
expose its original process handle; a very small spawn-to-binding window and a
theoretical same-parent, same-image PID-reuse race remain.
The subsequent full Windows validation passed 255 frontend tests and 62 Rust
tests, with four environment-dependent Rust tests ignored.
The isolated `test-gateway-headless` run also passed with the actual bundled
gateway: manager startup and shutdown, missing-sidecar reporting, and startup
timeout reporting. This does not exercise normal window-close or tray behaviour.

On 2026-12-02, a new unbundled QA executable built from the current Desktop
source was run with the CueMesh candidate identified by SHA-256
`AB34566551A4821C8DC060386E831A9A29701391718222ABC7C27F347AEA0D57`.
The forced-exit sidecar test passed, including preservation of an unrelated
test process. A separate read-only DCC-CUA 1.22.0 snapshot of the exact QA
window (PID 4048, HWND 5770750) showed the primary Agent, enabled composer,
model and voice entry points, and instance and marketplace navigation. The
send button was disabled while the composer was empty. No clicks, text entry,
streaming, authorization, or microphone operation were exercised. The task
and the test-owned processes were stopped after the observation; this is not
evidence for normal window close, tray interactions, or existing sessions.

A later isolated native-close investigation used DCC-CUA 1.22.0 bound to PID
53880 and HWND 5246378. The semantic snapshot did not expose a title-bar
close control. A pixels-only snapshot showed the exact test window, but native
state reported a different foreground process and required activation scope
before input. No close click or activation was attempted. The task was stopped
and the test-owned Desktop and gateway were cleaned up; this does not prove
whether closing the main window exits or remains available through the tray.
At that point, the pre-fix main-window `CloseRequested` handler stopped voice
but did not itself prevent window destruction.

In a subsequent isolated pre-fix test (DCC-CUA 1.22.0, PID 58612, HWND
2821612), the native close input reported an uncertain completion after the
target became hidden. Independent process and DCC-CUA window inventory checks
showed that the Desktop and its owned gateway were alive while the main window
was gone. A second launch of the same isolated executable exited, and the
original process still exposed only its hidden routing window. The test-owned
processes were subsequently cleaned up. The main-window close handler has now
been changed to prevent destruction and hide the window, so the existing tray
and single-instance restore path can find it. A rebuilt isolated candidate
passed the forced-exit sidecar test, but the post-fix close/reopen interaction
is not yet verified: Windows refused the DCC-CUA foreground activation for the
exact new test window, and no further input was attempted.

The current source routes explicit tray exit through `app.exit(0)` and performs
owned gateway, Agent session, and voice cleanup on `RunEvent::Exit`. The
isolated headless gateway test exercises manager shutdown, but does not prove
that a real tray click reaches this path. Tauri 2.12.7's mock runtime makes
window `hide` and `show` no-ops and reports visibility as true, so it cannot
verify hide-to-tray or restoration. Both real interactions still need DCC-CUA
acceptance when the isolated window can be activated.
