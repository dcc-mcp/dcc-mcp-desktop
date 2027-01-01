# Local runtime smoke checks

These checks use isolated data directories and test-owned processes. They do
not attach to a running DCC or modify an existing scene. Run them on Windows
from the repository root, with the required DCC adapter installed in the
selected host environment.

```powershell
vx just test-maya-gateway-isolated "<absolute path to mayapy.exe>"
vx just test-blender-gateway-isolated "<absolute path to blender.exe>"
vx just test-blender-cuemesh-isolated "<absolute path to blender.exe>" "<absolute path to cuemesh.exe>"
vx just test-native-voice-windows
vx just test-preview-launcher-exit
vx just test-gateway-headless
```

The Maya and Blender checks start a private gateway and a disposable host,
verify registration and readiness, and call a read-only scene tool. The
Blender check also exercises the gateway MCP route and confirms a unique
object in the unsaved test scene. The voice check uses generated audio; it
does not prove that a physical microphone or WebView permission works.
The Blender–CueMesh variant additionally starts a private CueMesh, verifies
that its instance directory contains the exact registered Blender instance,
and resolves that instance to a DCC message context. It uses an isolated
gateway admin database and does not attach to an existing scene.
The headless gateway check starts the bundled sidecar in an isolated registry
and admin database, verifies its identity and shutdown, and opens no Desktop
window. It does not replace a native window startup check.

Use a specific CueMesh binary and Podman image for integration checks:

```powershell
vx just test-cuemesh-subagents "<absolute path to cuemesh.exe>"
vx just test-cuemesh-process-cleanup "<absolute path to cuemesh.exe>"
vx just test-cuemesh-main-plugin "<absolute path to cuemesh.exe>"
vx just test-cuemesh-podman "<local cuemesh image>"
```

`test-cuemesh-podman` checks the Desktop request layer against two isolated
containers, including cross-token rejection, cross-instance session isolation,
event replay, and output received before a fixture Agent run completes. It
does not prove cross-machine TLS or a real Agent login.
`test-cuemesh-subagents` also checks that a Skill ID advertised by the Agent
is sent in a run and that the selected guidance, without an unselected one,
reaches an isolated Agent fixture. It does not prove that every external
provider advertises per-run Skills. The fixture also queues a follow-up after a
child starts and stops the original run by ID. The test checks that an
unconfirmed CLI outcome blocks the dependent prompt before dispatch, leaves
the sibling result intact and creates no false completion event.
`test-cuemesh-main-plugin` checks registration, binding, restart recovery and
unbinding for the default main Agent against an isolated daemon; its reserved
`.invalid` endpoint is never contacted and does not prove a real MCP call.
Real CodeBuddy, Codex and Claude smoke checks require their respective installed,
authorized runtimes and use temporary CueMesh data directories:

```powershell
vx just test-cuemesh-codebuddy "<absolute path to cuemesh.exe>"
vx just test-cuemesh-codex "<absolute path to cuemesh.exe>"
vx just test-cuemesh-claude "<absolute path to cuemesh.exe>"
```

For an end-to-end test of a registered provider with a local CueMesh source
checkout, set `CUEMESH_BACKEND_ROOT` to that checkout and run
`vx just test-cuemesh-provider`. This opt-in fixture uses a separate Cargo
target directory, a loopback server, and test-owned credentials; it does not
connect to a real external Agent. See the [fixture guide](../../scripts/tests/provider-fixture/README.md)
for its offline dependencies and optional build-directory setting.

On Windows, `vx just test-workbuddy-bundled-acp` probes the signed WorkBuddy
5.12.1 bundled CLI using a temporary workspace. If the installation contains
an operational ACP bundle and an inherited login, it sends two test prompts;
otherwise the check fails and reports the stage reached. A failure before the
ACP handshake does not determine the account's login status. To inspect a
different version, pass `--version <major.minor.patch>` to
`scripts/tests/workbuddy-acp-smoke.mjs`; `--app` and `--entry` may also specify
its executable and CLI entry explicitly.

WorkBuddy's [Open API](https://open.workbuddy.cn/docs/openapi) also documents
cloud tasks and an ACP streaming channel. That route requires a registered
third-party application and user authorization; it is distinct from the
local assistant's submission and account-history APIs.

The managed Windows HTTP ACP preview uses CueMesh's dedicated WorkBuddy
runtime status and start/stop API. `initialized` confirms the owned service
and ACP initialization, not account login. Login is verified separately by
`session/new`; the isolated account profile is discarded when the daemon
stops. The current ACP contract supplies no browser URL for an embedded
login card. A successful fixture does not prove a real account login.

An independent inspection of `@tencent-ai/agent-sdk` 0.3.308 found an
experimental `unstable_v2_authenticate` API that accepts an environment,
method, executable, and environment variables. Its CLI control transport
exposes an `auth_url_callback` and an `auth_result_callback`. A prior isolated
probe observed an HTTPS URL on a checked official domain, without opening it
or completing login. The SDK authentication result can contain a token and
must not be copied to chat or logs. WorkBuddy's CLI declarations also describe
`WORKBUDDY_CONFIG_DIR` for isolated configuration; that alone does not prove
that SDK authentication and the managed ACP process use the same account
store. The SDK flow is therefore a candidate adapter, not a working Desktop
login: an isolated authorized login followed by `session/new` on the same
managed ACP connection is still required before reporting success.

For UI checks, follow [the DCC-CUA regression loop](ui-control-regression.md)
and bind the exact process and native window before observing or acting.

On PC8, a read-only Windows `System.Speech` recognizer enumeration reported an
installed `zh-CN` engine (`MS-2052-80-DESK`). No audio device was opened and
no recording or transcription was attempted; engine presence does not verify
microphone access, recognition accuracy, or the Desktop voice interaction.

## Personal Agent candidate compatibility

The `personal_agent` integration test runs the embedded CueMesh router with
temporary storage and two independently constructed SDK clients for one
synthetic owner. Both clients use the same pinned SDK revision as the voice
bridge. The HTTP adapter is a test dependency. Desktop continues to submit
scheduled work through its existing session permission checks.

Replaying a permitted render event must yield one queued run and one user
task. After the other client edits and pauses the schedule, the previous
revision must fail both a save and a manual run. An explicit resume after
cancellation keeps the task and session but returns a new run. The test
starts no worker. Model output, cross-account isolation, artifact editing,
delivery and signed native voice acceptance require separate evidence.

## Preview verification: 2026-12-01

The Windows model-performance preview used a CueMesh executable with SHA-256
`CD91C6C70E77F26B79A8FA05D4C4C222FFC0C1C6EAD43B661DAF283458D49D73`.
With isolated CueMesh data, `test-cuemesh-codex` verified a real Codex session,
model and reasoning-effort readback, streamed output, and persisted session
settings. `test-cuemesh-codebuddy` also completed a real session with confirmed
model and reasoning-effort readback and streamed output; it used the existing
user Hook configuration. `test-cuemesh-claude` completed a real streamed reply with selected
model and effort options. `test-cuemesh-process-cleanup` verified cancellation,
shutdown, forced parent exit, same-port restart, and preservation of an
unrelated test process. The gateway headless startup checks also passed.
Blender 5.1.1 passed `test-blender-cuemesh-isolated` against the same CueMesh
binary, including gateway registration, context resolution, and read-only
scene inspection through both CLI and MCP.
One local Codex session measured 3,887 ms for the first model-options read and
3 ms for the immediate repeat; this is a single observation, not a latency
guarantee or a measurement of the native Desktop UI.

These checks do not establish real WorkBuddy account login or microphone
capture. A later isolated Desktop window did start a gateway whose PID was
confirmed as its descendant and whose configured port returned health; that
does not establish that GUI interactions succeeded. A prior CodeBuddy prompt was reported as blocked by a hook, but
the later successful smoke does not explain or resolve that intermittent
failure. Do not modify or bypass the user's hook to make a smoke test pass.

## ACP session isolation finding: 2026-12-01

An isolated synthetic ACP fixture against the performance-preview executable
`CD91C6C70E77F26B79A8FA05D4C4C222FFC0C1C6EAD43B661DAF283458D49D73`
sent notifications for the active upstream session, a different session, and
missing and null session IDs. The executable attributed all four to the active
run. The resulting persisted `prompt.delta` and assistant message do not retain
the upstream session ID, so the Desktop cannot reliably remove the unwanted
data after the fact. This fixture establishes a protocol isolation defect; it
does not establish that a real provider has leaked a user's data.

An isolated older CueMesh source worktree passed a regression that accepts only
matching session IDs. That patch has not been applied to the performance build:
the source for that build could not be recovered, and the older worktree does
not include all of its verified WorkBuddy, approval, and model behavior. Do not
replace the performance build with that worktree's executable or describe the
preview as fixed. Once the performance source is recovered, apply and test the
server-side filter before packaging, preserving the explicit approval contract.
The [reference patch](cuemesh-acp-session-isolation-reference.patch) is for the
older `e169e901` baseline only; it is an implementation reference, not proof
that the performance build has been fixed.

The isolated candidate with SHA-256
`1652FCE100C863041CC102A3BDD0E7120EA128BE13150084940EB097B1001723`
passes the session-isolation fixture and a real CodeBuddy reply with model and
thought-level readback. However, `vx just test-cuemesh-codebuddy <candidate>`
fails because the persisted user message has no matching `run_id`. The Desktop
uses that identity to reconcile streamed and persisted messages; therefore the
candidate is not ready for integration or replacement until this contract and
the other missing provider capabilities are restored and verified.

A later isolated candidate, SHA-256
`B0EF99BA3D20AE639C8693C5274B592B35793CBF9F8B4A50B5970E0C359A00E8`,
passed the same Desktop CodeBuddy smoke including the `run_id` assertion and
passed the synthetic ACP isolation regression. A separate real Codex single
turn also completed. This is still a development candidate: its approval,
subagent, WorkBuddy, and option-switching parity have not all been verified.

### Isolated candidate compatibility audit

The subsequently built development candidate has SHA-256
`AF6A9CFF48836CA59DD0559C8AE3DAF928DE8A017A787BFE99613BAECA20FCB1`.
It is not the executable bundled in the existing performance preview.

- Synthetic ACP tests verified session-ID filtering, message/run provenance,
  and explicit approval decisions. Real CodeBuddy and Codex text streams also
  completed; the Desktop CodeBuddy smoke confirmed one user message with the
  correct run ID. Claude's real Desktop smoke passed with a model and effort.
- The Desktop Codex smoke stopped at session model discovery with HTTP 501;
  the earlier real Codex test covered text streaming, not model selection.
- A separate loopback-only probe passed the candidate's real `/agents` and
  `/runtimes` responses to the Desktop capability selector. The Codex runtime
  reported `entrypoints.acp.available=true` and `availability.can_submit=true`,
  but omitted `availability.command_available`. At that time the Desktop
  selector returned `supportsCueMeshConversation=false`. The selector now
  accepts explicit `can_submit=true` for a registered native provider while
  rejecting an explicit false availability flag; regression tests cover both
  cases. This fix has not itself been verified in a live Desktop window, and a
  backend-only successful reply is not proof of that integration.
- The same loopback-only check found the Desktop selector accepted the
  candidate's CodeBuddy and Claude runtimes for chat, with session options
  for CodeBuddy and a per-run options catalog for Claude. This verifies
  capability selection, not a live Desktop-window conversation or approval.
- The subagent smoke stopped at runtime capability discovery because the
  expected parent capability was absent; it did not exercise dispatch.
- WorkBuddy Enterprise and Local smoke tests each received HTTP 404 at their
  initial unauthenticated route checks. Neither test reached a real login.
- The CodeBuddy model switch and restore succeeded in an isolated session;
  the separate reasoning-strength restore request returned HTTP 502.
- In the isolated lifecycle fixture, cancellation during Codex initialization
  ended the test Agent process, but its test child remained alive after four
  seconds. An enclosing test-owned Windows job cleaned up the fixture after
  the test. This is not a result for the existing performance executable.
- Static inspection of the candidate's daemon stop path found only PID
  liveness checking before process-tree termination, without executable or
  process-creation identity validation. A synthetic stale-state probe did not
  reproduce termination: the local `taskkill` guard script was unavailable,
  the command failed, and the test-owned unrelated process remained alive.
  Do not infer this static finding applies to the performance executable.

The candidate remains unsuitable as a drop-in replacement. No candidate was
published, and these checks did not replace the existing service or preview.

### Lifecycle and options candidate

An isolated development candidate with SHA-256
`CE711C771AC404F56EFC9237D0A52922C5B382325EBA8B86D4076E0E3E7150B4`
was subsequently checked without replacing the existing preview. Its CueMesh
workspace tests and isolated ACP fixture passed session filtering, approval,
and message provenance. Desktop smoke scripts passed real CodeBuddy and Codex
streaming with settings readback and a real Claude run with a selected model
and effort. The Codex session settings are held in daemon memory; these
checks do not establish persistence across daemon restarts.

The isolated process cleanup fixture passed cancellation, graceful shutdown,
forced parent exit, same-port restart, and unrelated process preservation.
A separate test rejected daemon records with a wrong creation time or binary
path and stopped a correctly identified isolated daemon. The Windows hidden
console flag has not been verified visually.

`vx just test-cuemesh-subagents <candidate>` still fails at the parent
capability assertion: the value is absent where `true` is expected. It does
not reach dispatch, cancellation, or Skill scoping. The WorkBuddy Enterprise
configuration and Local smoke scripts both received HTTP 404 at their first
unauthenticated route checks, where HTTP 401 was expected; neither reached
login. An expanded real CodeBuddy smoke test twice failed when restoring the
original thought level after a completed run: CueMesh returned HTTP 502 with
`ACP runtime did not confirm the requested option`. The second run checked
that the original level was still advertised before attempting the restore.
This candidate is not a full replacement for the preview.

### Subagent candidate

The later isolated candidate with SHA-256
`A301EB4DF0F936BB0128C6CA149E0176A8AD89DE269576D62DE2F3498CB81771`
passed `test-cuemesh-subagents` against the Desktop fixture. It covered
advertised per-run Skill guidance, two concurrent child sessions, idempotent
assignment, streamed continuation, cancellation, and parent event replay.
A SQLite reopen test covered persistence of pending dispatch and result
events. These are fixture results, not proof of autonomous delegation by a
real model or DCC binding. Real Codex and Claude smoke tests and the isolated
process cleanup and ACP isolation/approval fixtures also passed.

The enhanced real CodeBuddy smoke still failed on thought-level restoration
with the same 502. A separate direct ACP probe observed a successful RPC
response without confirmation of the requested value in either its response
or a same-session configuration notification. The follow-up conversation
after restore has not run. WorkBuddy managed login remains unverified; this
candidate has not replaced the preview.

### WorkBuddy configuration candidate

The isolated candidate with SHA-256
`CCC6D917D107AEEA639F60E67701FBD9D5BC882B3E277AE37EC52C097B941665`
passed the Desktop WorkBuddy Enterprise configuration and Local setup smoke
scripts that returned 404 on the earlier candidate. An isolated Enterprise
HTTP/SSE fixture covered an existing session, text stream, cross-session
filtering, and disconnect cleanup. These checks used test-owned credentials;
they did not verify a real cloud account. Local setup can produce an official
authorization action, but OAuth callback exchange, local messaging, and the
installed WorkBuddy HTTP ACP managed startup remain unverified. The candidate
also passed the Desktop subagent fixture, real Codex and Claude streaming,
ACP isolation/approval fixture, and process cleanup tests. It has not replaced
the preview; CodeBuddy thought-level restoration remains unresolved.

The later isolated candidate with SHA-256
`485DEFD267B7175BC2C25A0D520887D1748FE034ED3CB39FA45CBD4DB183E292`
was tested with the installed WorkBuddy 5.12.1. The test verified the Tencent
signature, started the owned service in a disposable profile, confirmed the
listener and ACP initialization, received an official HTTPS authorization
action, and confirmed that cancellation invalidated the action and stopped
the owned service. It did not open a browser or complete account login. Only
`session_verified` after an actual authorized `session/new` can establish
login; managed chat and that account verification remain untested. This
candidate has not replaced the preview.

A follow-up isolated probe checked only the official action's structure: no
fragment, non-default port, or userinfo was present. The full URL and query
were not printed. This agrees with the Desktop host's current URL checks; it
does not verify browser launch or successful authorization.

The later candidate with SHA-256
`15F0A54761612BE7F075EA73F4F737ABADA20559FB21699CF656B806D511296F`
passed an isolated managed HTTP ACP fixture for session reuse, streamed
responses, approval, cancellation, run provenance, and cross-session
filtering. An installed WorkBuddy 5.12.1 test verified that an unauthenticated
session is rejected before enqueueing a run; the authorized chat path remains
untested with a real account. `vx just test-cuemesh-workbuddy-readiness
<candidate>` additionally starts only an isolated CueMesh service, reads its
real Agent/runtime contract, and checks that Desktop does not offer chat while
the managed runtime is unverified. It does not start WorkBuddy or authenticate.

### Session options follow-up

The later isolated Windows candidate with SHA-256
`AFE3C08DF872F70307EF409B615FC995CB14309481CEC125586970EF11AFCD3D`
was checked without replacing the existing preview. With a real Codex runtime,
the same session submitted a new turn directly after a daemon restart and
streamed a response using its previously confirmed model and reasoning
effort. Isolated tests also covered migration, session isolation, queued
option snapshots, and invalidation after catalog changes.

An isolated real CodeBuddy session confirmed the restored default thought
level by matching the successful RPC response with a same-session update.
The full Desktop smoke did not pass its first fixed-response text assertion:
the turn completed and streamed an assistant message, but the required text
was absent, so the post-restore follow-up was not exercised. This is not a
passing end-to-end CodeBuddy result.

A subsequent run of `vx just test-cuemesh-codebuddy <candidate>` against the
same binary passed the complete real CodeBuddy smoke: model switch and restore,
thought-level restore and a streamed follow-up in the same session, and one
persisted user message associated with the run ID. The earlier failed
fixed-response assertion remains recorded above; model-generated output is not
deterministic. This does not resolve or verify every historical hook failure.

`vx just test-cuemesh-workbuddy-readiness <candidate>` also passed against
this candidate: the unverified runtime was not offered for Desktop chat. It
did not start WorkBuddy or perform authentication. Desktop component tests
separately cover the setup entry, routing to Agent settings, and presence of
the HTTP ACP authorization component when chat is unavailable; they do not
prove a browser opened or an account was authorized.

### Model option latency investigation

On 2026-12-02, `vx just test-cuemesh-codebuddy-desktop-options` against the
isolated candidate `AB34566551A4821C8DC060386E831A9A29701391718222ABC7C27F347AEA0D57`
exercised the current Desktop view and real installed CodeBuddy without sending
a prompt. One sample measured session creation at 8 ms, the first ACP option
read at 3143 ms, option writes at 13–15 ms, and repeat reads at 2 ms. The
React test renderer observed 3206 ms until the model control was enabled,
76 ms for the model change, and 77 ms for the effort change; those control
measurements include 50 ms polling and a mocked Tauri bridge. Both options
were read back and restored. This is a single loopback sample, not a Desktop
window or input-latency benchmark, and does not prove all delays have the same
cause. The script reports only operation names and durations, not values or
session identifiers. Neither the candidate nor the existing preview was replaced.

The same no-prompt Desktop component probe against the release executable from
main `900c8e1c38dbd8f77b97537c034a722949f341d4` read and changed both
options, verified the changed values, and restored the initial model. Restoring
the initial effort issued a fourth option PUT and received HTTP 400 (59 ms);
the test failed and therefore did not verify effort restoration. The initial
option read took 3102 ms and the immediately repeated read 2 ms in this single
run. The probe intentionally does not print option values or response bodies,
so the reason for the rejection remains unconfirmed. This result is for an
isolated service/session and does not imply the active Desktop is using main.

The CueMesh task subsequently tested a local, uncommitted patch based on
`900c8e1c` with the original Desktop component assertions and real CodeBuddy.
The debug executable SHA-256 is
`5A9DB74C55D49C0DA94EE35D5AFC7915ADB61C2CFADEFF26CB67F3A5B815CA27`;
model and effort switching, restoration, and readback passed with no prompt.
The task's local verification record, kept outside this repository,
also records synthetic adapter guards and the scoped cleanup wrapper needed for
the Windows test process tree. The patch accepts CodeBuddy's normalized default
only when its response agrees with a notification for the same upstream session.
ACP has no request correlation ID, so delayed same-session notifications cannot
be proven causally fresh. This debug executable is not a distributable and has
not replaced the existing service. Cold startup latency was not improved.

On PC8, an earlier loopback-only timing probe used the then-current candidate and
three fresh sessions per runtime. Each session's first option read includes
any upstream initialization; the immediate repeat reads the same session.
These are local observations, not a UI benchmark or a general latency guarantee.

| Runtime | First read (ms) | Immediate repeat (ms) |
| --- | --- | --- |
| Codex | 3676, 1525, 1255 | 5, 5, 6 |
| CodeBuddy | 7265, 8161, 9195 | 5, 8, 9 |

A second isolated direct CodeBuddy ACP probe used the installed CLI without
CueMesh, sending only `initialize` and `session/new`. Across three samples,
initialize took 7505, 5832 and 10119 ms; session/new took 218, 341 and 253 ms.
This supports upstream startup/initialization as a major contributor for the
observed CodeBuddy cold reads. It does not measure Desktop rendering or prove
that every model-selection delay has the same cause. The temporary, no-prompt
probes ran from a local temporary directory and are not part of this repository.

A later isolated CueMesh candidate with SHA-256
`3FBF846162C72C5E9A3E17C9914A544CDA3C6C4F5E0CF0868F0F331E74E3E633`
replaces the global initialization wait with per-session coordination. Its
fixture showed independent sessions initializing concurrently, duplicate
requests for one session sharing one process, continued option reads while a
different session streamed, targeted cancellation, and owned-child cleanup on
daemon shutdown. On PC8, both the baseline and candidate real CodeBuddy reads
hit the ACP timeout, so no real-provider speedup, model readback, streaming or
cancellation result was established for this candidate. It has not replaced
the existing preview.

On a later PC8 run, the same candidate passed the real CodeBuddy Desktop smoke:
model switch and restoration, thought-level restoration, a streamed follow-up
in the same session, and exactly one user message associated with its run ID.
The smoke does not exercise real-provider cancellation. Sequential cold option
reads measured 3794, 4630 and 5676 ms for this candidate versus 4357, 4345 and
3033 ms for the preceding candidate, with immediate repeats between 2 and 7 ms.
These small sequential samples do not establish a single-session speedup; the
cross-session concurrency finding above remains fixture-based. Neither binary
has replaced the existing preview.

The candidate source is also preserved in the isolated non-temporary worktree
`G:/PycharmProjects/github/cuemesh-candidate-3fbf846-20261202`, based on
`e169e901d7f495c8414760162c1620ad095e0494`. Its 26 changed files matched the
original temporary worktree when copied. A source rebuild succeeded, but its
binary SHA-256 (`FDDB4BAB1A80F625FB049888A2778EC3B0E017BAD9F08C49621AB1B92F51646A`)
differs from the original candidate; byte-for-byte reproducibility is unproven.
The original and rebuilt binaries each passed the updated ACP concurrency
fixture twice using an explicit synchronization barrier. The previous fixed
1.75-second overlap assertion failed under scheduling delay. The rebuilt
binary has not yet passed the real-provider checks recorded for the original.
Subsequent isolated PC8 checks of the rebuilt binary passed real CodeBuddy
model switching and restoration, thought-level restoration and streaming with
one run-bound user message; real Codex model and effort selection, streaming and
session retention; and real Claude model and effort selection and streaming.
Its WorkBuddy authorization-action probe failed twice at the initial runtime
status with `unsupported_installation`, before ACP initialization. The original
candidate passed that probe earlier on the same machine. A later read-only
comparison found that both candidates now return `unsupported_installation`:
the local WorkBuddy installation is 5.12.2, while both candidates look for
5.12.1. The installed 5.12.2 executable has a valid Authenticode signature;
its managed startup and authorization flow have not yet been verified. These
results do not establish a source or build difference between the candidates.
The later 5.12.2 compatibility candidate with SHA-256
`19B7266A4963360F03D4AA39469AFFE55275736257D017828E0E74842572A14E`
passed the WorkBuddy authorization-action probe on the installed signed 5.12.2:
managed startup, ACP initialization, official action and cancellation. The
5.12.1 validation rules remain present and installation discovery is covered
by tests, but 5.12.1 was not retested on a real installation in this run. No
browser was opened and neither account login nor post-login chat was verified.
Subsequent isolated tests of this exact compatibility candidate also passed
real CodeBuddy model switch/restore, thought-level restore, streaming and one
run-bound user message; real Codex model and effort selection, streaming and
session retention; and real Claude model and effort selection and streaming.
The ACP synchronization-barrier fixture passed cross-session initialization,
streaming isolation, targeted cancellation and owned-child cleanup. The
Desktop readiness test also confirmed that an unverified WorkBuddy runtime is
not offered for chat. These results do not verify Desktop window interactions,
real WorkBuddy account login or microphone access.
The same candidate passed `test-blender-cuemesh-isolated` with Blender 5.1.1:
CueMesh discovered the test-owned instance and its context, while CLI and MCP
read the isolated test object. `test-cuemesh-process-cleanup` also passed
fixture cancellation, console-break and forced-parent shutdown, same-port
restart, and unrelated-process preservation. These are isolated tests; they do
not verify an existing user scene, a docked UI, or real-provider shutdown.
The Desktop subagent contract fixture also passed per-run Skill guidance,
parent/child polling, streaming, idempotent start, continuation replay and
cancellation; it does not prove autonomous delegation by a real model.
On 2026-12-02 the preserved candidate source was also built as the local Linux
image `localhost/cuemesh:desktop-contract-wb5122-20261202` (image ID
`cf2441048547f09f0d1beea6306807ce08063805683d0e158abb86c74affcb89`).
`test-cuemesh-podman` passed with two isolated containers, including Desktop
request routing, token/session isolation, streamed event replay and cleanup.
After platform-gating the WorkBuddy HTTP implementation, the Linux server
library compiled with `-D warnings` and Windows WorkBuddy unit tests passed
(three passed, one real-installation test ignored). A derived image rebuilt
from the same source with that change,
`localhost/cuemesh:desktop-contract-cfg-20261202` (image ID
`538645d3787542b644b588de724dc257d9263921e0c7010c6510dcc08f83b216`),
also passed the two-container Desktop contract test. The image is not the
Windows executable. The tests use fixture Agents and loopback port mappings;
they do not validate a real remote network or provider. The existing Windows
candidate was not rebuilt or retested after this source-only cleanup.
The subsequent Windows source rebuild has SHA-256
`18FF9122465B1515390493D599580B6583DD4EAB297A7983330496E1C503EAE6`.
It passed the real WorkBuddy 5.12.2 startup/action/cancellation probe and real
Claude model/effort selection and streaming. The CodeBuddy conversation failed
with an upstream HTTP 429 quota error; no repeated request was made. Codex
option selection succeeded, but its turn failed with a generic app-server
error, so the reason and streaming behavior for this build are unconfirmed.
Neither real WorkBuddy account login nor Desktop UI interaction was tested.
The follow-up Windows candidate with SHA-256
`AB34566551A4821C8DC060386E831A9A29701391718222ABC7C27F347AEA0D57`
classifies only allowlisted structured Codex `turn.error.codexErrorInfo`
values. Unit and isolated app-server fixture tests covered empty completion,
interruption, quota, rate limit, authorization and unknown failures without
returning provider-supplied text. The same binary passed real Codex model and
effort selection and streaming, plus the real WorkBuddy 5.12.2 initialization,
authorization-action and cancellation probe. It does not establish the cause
of the earlier Codex failure or verify WorkBuddy account login.
The isolated Windows CueMesh worktree also passed `vx just test-rust` after
the Codex error-classification change. This workspace test includes fixture
tests and ignored environment-dependent tests; it does not replace the real
provider and device checks described above.
The same source changes passed a Linux `-D warnings` server-library build. An
updated local Linux image `localhost/cuemesh:desktop-contract-codex-errors-20261202`
(image ID `7ff588472c10747546a196b978fc55409a082b389dc21774e05dbea6eabacf2c`)
also passed the isolated two-container Desktop contract test. This test uses
fixture Agents and loopback connections, not real remote provider accounts.

An isolated comparison against the separately built mainline executable at
commit `243292a6d337eb3eed202fd5125bb466be5bd776` (SHA-256
`029F4A00A138E143CA1F731606985A1BF59F7E1A17E917727157C7F7BD71CA2A`)
did not pass two Desktop preflight contracts. The WorkBuddy fixture reported
`entrypoints.acp.transport` as `endpoint` rather than `workbuddy-http-acp`;
the subagent fixture did not receive `runtimes[].subagents.parent`. These
failures happened before either test exercised session behavior. They do not
prove that other integration routes are unavailable, but the mainline build
must not be presented as equivalent to the isolated candidate on this basis.
An isolated mainline probe further confirmed that the legacy WorkBuddy
endpoint reported `available=false` while the previous Desktop readiness
fallback treated it as chat-ready. The Desktop now rejects that unavailable
legacy endpoint; a separately declared provider remains governed by its own
readiness contract. The same isolated probe confirmed the corrected result.
No existing mainline service or user session was used by the comparison.
The mainline maintainer's source review confirmed that its WorkBuddy integration
uses a CodeBuddy CLI stdio ACP entrypoint; it does not implement the candidate's
managed HTTP runtime/auth/action routes. The mainline also lacks the candidate's
subagent runtime declaration, session endpoint and relationship tables. Moving
those changes requires a separate review, including PostgreSQL and generation
fencing compatibility. The candidate remains an uncommitted worktree, not a
stable source commit.
An additional isolated real CodeBuddy probe waited for a streamed delta, then
cancelled the running turn and observed the `cancelled` status. It also
confirmed exactly one user message belonged to that run. The probe used a
test-owned session and a no-tools prompt; it did not test Desktop window clicks.
The Desktop readiness smoke against this candidate also confirmed an unverified
WorkBuddy runtime is not offered for chat; it did not start or authenticate it.
On 2026-12-02, the same candidate also passed the isolated Windows probe, now
available as `vx just test-cuemesh-workbuddy-auth-action <cuemesh.exe>`.
The installed signed WorkBuddy runtime initialized, returned an official HTTPS
authorization action, and confirmed cancellation before the owned runtime was
stopped. The probe neither opened a browser nor authenticated an account; it
does not verify Desktop browser launch or `session_verified`.
Subsequent real-provider smoke runs against the same candidate also passed for
Codex (confirmed model and effort, streamed reply, session-option retention)
and Claude (selected model and effort, streamed reply and completed run). These
are isolated CLI/provider tests, not Desktop window or microphone acceptance.
The later `test-cuemesh-process-cleanup` run passed against this candidate for
fixture cancellation during initialization, console-break shutdown, forced
parent exit, same-port restart, and preservation of an unrelated test process.
It uses test-owned processes and does not prove real-provider or Desktop window
shutdown.
The Desktop subagent contract fixture also passed for per-run Skill guidance,
parent/child polling, streaming, idempotent start, continuation replay, and
cancellation; it does not prove a real model autonomously delegates work.
The same candidate passed `test-blender-cuemesh-isolated` with Blender 5.1.1:
the isolated gateway registered the test-owned standalone Blender, CueMesh
found that exact instance and resolved its context, and the CLI and MCP routes
read the test object. This does not verify a docked UI or an existing user
scene.
Separately, `test-cuemesh-podman localhost/cuemesh:runtime-contract-20261201`
passed the Desktop request contract against two isolated remote-mode CueMesh
containers. This is the existing Linux test image, not the Windows candidate
above; it does not prove those binaries have identical source or behaviour.

Desktop now shows distinct status text while preparing model options and while
waiting for a model or reasoning change to be confirmed. Controls and sending
remain disabled while the mutation is pending. A component test covers the
pending states and their removal after confirmation, alongside the existing
session-isolation checks. This improves feedback but does not reduce upstream
initialization time or substitute for a real window test.

On a later PC8 full-gate run, 251 of 252 frontend tests passed; the identity of
the original failure was lost when output was truncated. A lower-concurrency
retest also passed 251 of 252, with the Windows speech bridge test timing out at
its 20-second process limit; an isolated run of that test also timed out. A
separate no-microphone probe
measured 21.7 seconds for a bare PowerShell `exit 0` and 63.2 seconds for the
unsupported-language bridge invocation, which eventually returned the expected
`no_recognizer` event. This identifies severe process startup/bridge latency in
that environment, but does not establish real microphone input functionality.
The failed gate is not a passing frontend validation.

After the machine recovered, a subsequent `vx just validate
x86_64-pc-windows-msvc` completed successfully: 255 frontend tests and 58 Rust
tests passed; four environment-dependent Rust tests were ignored. The Windows
unsupported-language speech bridge test also passed separately in 4.4 seconds
without opening the microphone. This does not establish real dictation quality.

The separate Rust suite finished with 56 passed, two failed and four ignored.
Both failures waited up to ten seconds for an ACP fixture to start or enter its
prompt. A serial rerun passed the initialization case but still timed out
waiting for the prompt case. A separate probe starting an empty Node child
process took 11.1, 18.7 and 12.1 seconds across three samples. This shows that
the current machine can exceed the fixture deadline before doing useful work;
it does not by itself prove the prompt-shutdown path is correct. No user
process was stopped and no test timeout was changed.

A later serial rerun again passed the initialization shutdown case and timed
out before the prompt shutdown case. On the same machine a separate direct
probe of the test's `acp-fixture.mjs` required 10.75 seconds to receive its
initialize response and be ready for `session/new`, exceeding that test's
10-second setup deadline. This is evidence about fixture startup, not a pass
for the shutdown path.

The two Rust shutdown tests now allow up to 60 seconds for their test-owned
fixture to reach the required state on a loaded host. The actual shutdown
assertion remains under five seconds and checks that the matching child exited.
Both cases passed serially, and a later complete Rust run passed 58 tests with
four environment-dependent tests ignored. This is a fixture result, not a
desktop window or real-provider shutdown acceptance test.

The isolated `tests/cuemesh-voice-component.test.mjs` run passed all 24 tests.
These use mocked providers and cover native cancellation, late events, session
changes, error handling, and draft preservation; they do not open a real
microphone. Native startup now has a 90-second readiness deadline starting at
the user's start action, including event-listener setup. On timeout
it reports the error and requests cancellation of that session; a new session
must wait until backend release is confirmed. The timer is cleared on ready,
cancellation or termination. If the start IPC itself never settles, cancellation
also remains pending rather than claiming the process has stopped. The native
Windows bridge loads assemblies and compiles its helper on each start; their
individual contribution to latency has not been measured.

A later `vx just test-native-voice-windows` run passed with generated zh-CN
audio: natural completion, graceful finish retaining a pending final result,
and cancellation after parent disconnect. The test substitutes a wave-file
input and does not open a microphone or validate Desktop microphone permissions.

`vx just test-preview-launcher-exit` also passed on an isolated copied launcher:
the startup mutex was released while a simulated dependency-error presentation
was still open, and the copied launcher exited after that presentation was
released. This checks the error path, not normal Desktop shutdown or the
processes belonging to an existing user session.

A separate mocked regression also passed for timeout while the start IPC is
still pending: cancellation waits for that start to settle, a failed cancel is
shown as unconfirmed, and a retry targets the original session before starting
another. Another test verifies that a listener resolving after timeout is
detached without starting the expired session. These do not establish real
microphone or process behaviour.

The isolated WorkBuddy readiness probe now passes the candidate's actual
`/runtimes` response through the same ownership classifier used by Desktop
settings. It recognized the managed HTTP runtime while keeping unverified chat
disabled; the readiness probe itself did not start the runtime. The separate
`test-cuemesh-workbuddy-auth-action` probe checked the stopped and initialized
discovery states, initialized the signed runtime, obtained an official action,
and confirmed cancellation. Neither probe opened a browser, verified an account,
or exercised the real Desktop window. Mainline CueMesh 900c8e1c still lacks the
managed HTTP routes; these results apply only to the isolated candidate.

`vx just test-cuemesh-workbuddy-desktop-initialize <candidate.exe>` additionally
initializes the isolated managed runtime and passes its updated `/runtimes`
response through the Desktop classifier. On the signed WorkBuddy installation,
the classifier remained managed, unverified chat stayed disabled, and the
external login method was advertised. The probe did not initiate login and
confirmed that its test-owned runtime stopped before removing its temporary data.

`vx just test-cuemesh-workbuddy-settings-live <candidate.exe>` renders the actual
Desktop settings and WorkBuddy authentication components with a restricted HTTP
bridge to an isolated candidate. With the signed WorkBuddy installation, the
component's start action initialized the runtime and exposed the unverified login
entry; the test then stopped the isolated runtime. This is a React component
integration test, not a Tauri window or system-browser test. It does not start
authentication, use account credentials, or prove a logged-in conversation.

`vx just test-cuemesh-workbuddy-auth-component <candidate.exe>` extends the
isolated component check to request an official authorization action from the
real signed WorkBuddy runtime and then cancel it. The React test renderer
observed the action, requested its mocked browser opening once, and received
the terminal cancellation after two rapid cancel clicks sent only one request.
The test first exposed a Settings refresh race: reconstructing an equivalent
connection object could reset the managed status and cancel an active attempt.
Settings now keys that refresh by connection values, and a changed token still
forces discovery. The browser-open IPC is mocked; this does not prove a real
browser opened, an account logged in, or a WorkBuddy session was created.

`vx just test-cuemesh-codex-desktop-live <cuemesh.exe>` runs the actual
`CueMeshView` against an isolated CueMesh service and a real Codex runtime. On
the mainline 900c8e1c Windows executable, the view changed both the advertised
model and effort, sent one fixed non-sensitive prompt in the same session,
observed incremental output, and retained one user message and the final reply.
The session settings were confirmed again after the run. The test replaces the
Tauri IPC and visual Thread component with a restricted HTTP bridge and a React
test renderer; it is not a real Desktop-window, microphone, or approval test.

The same component harness also supports
`vx just test-cuemesh-claude-desktop-live <cuemesh.exe>`. Against the mainline
900c8e1c Windows executable and the real Claude runtime, the view selected a
model and effort from the advertised per-run catalog, included them in one
fixed non-sensitive prompt, observed incremental output, and retained a single
user message and final reply. The test confirms the submitted options and
completed stream; it does not independently verify Claude's internal settings.
The Codex component test was rerun successfully after sharing the harness.

`vx just test-native-voice-component` feeds synthesized zh-CN wave audio into
the Windows speech helper and routes its actual recognition events to the
Desktop `VoiceInput` component. The test verified a final result reached the
draft bridge while preserving existing text and without triggering a send. It
substitutes wave input in the test process and mocks the Tauri and composer
bridges; it does not access a microphone or validate a real Desktop editor.
The related `vx just test-native-voice-component-finish` fixture holds a real
recognition result, requests stop through the component, and verifies the final
result arrives afterwards and is appended without an automatic send. It uses
the same synthesized audio and mocked bridges, with no microphone access.

`vx just test-cuemesh-codebuddy-desktop-options <candidate.exe>` runs the same
Desktop view with the isolated candidate and installed CodeBuddy, without
sending a prompt. It selected and read back alternate model and effort values
in the same session, then restored the initial values. The first run reached
those assertions but failed to remove its test workspace with Windows `EBUSY`;
no specific process was identified as holding it. A subsequent run passed
after adding bounded cleanup retries. The earlier temporary directory remains;
this test does not prove a new CodeBuddy conversation while its quota is exhausted.

The isolated `test-cuemesh-acp-hook-contract` fixture found a concrete false
positive in the older performance-preview CueMesh binary: an ordinary successful
ACP assistant text containing `UserPromptSubmit operation blocked by hook:` was
reported as the synthetic hook-block failure. The same fixture completed on the
source-rebuilt candidate and mainline 900c8e1c; all three completed the fixture
with a nonblocking warning and retained a deliberately returned ACP blocking
error. The fixture does not execute the user's hooks, and it does not establish
whether that exact text caused the historical real CodeBuddy failure. The old
preview binary has not been replaced.

The two-container Desktop request test also passed against local image
`localhost/cuemesh:main-900c8e1`, whose OCI revision label is
`900c8e1c38dbd8f77b97537c034a722949f341d4`. It verified separate tokens and
sessions, event replay, and streamed fixture output before completion. Mainline
does not provide the WorkBuddy local connector and returns 404; the candidate
image rejects remote access with 403. The test accepts only those explicit
non-success outcomes and still rejects a successful connector response. It does
not establish real remote-network, provider-login, or TLS behaviour.

Live watching and session replay now share cursor validation. Tests cover short
non-advancing pages, regressing or malformed cursors, and preservation of an
accepted run when its stream cannot be monitored. The UI reports replay errors
until a valid retry succeeds. The candidate's isolated subagent fixture also
passed its real CueMesh event and cancellation path after this change; the
fixture does not establish real-model delegation or a real Desktop window.
