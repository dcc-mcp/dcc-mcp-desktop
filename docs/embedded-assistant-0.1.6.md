# DCC Buddy web 0.1.6

The [reviewed main build](https://github.com/dcc-mcp/dcc-assistant/actions/runs/51216754418)
contains 112 files. Its [source record](assistant-build-pin.json) and
[105 public asset hashes](../src-tauri/src/embedded_assistant/preview-current.json)
pin the same ZIP. The [earlier build](../src-tauri/src/embedded_assistant/preview-preferences.json)
also used version 0.1.6. Compare SHA-256 before staging either build.
The main workbench shares the conversation sources. Only the opt-in preview and
embedded adapters consume this ZIP.

The preview exposes follow-ups after a full read confirms the selected session,
run key, attempt and input capability. A progress read, session switch or write
invalidates that view. The broker rechecks the live attempt before sending and
returns a scoped receipt. A missing receipt never triggers an automatic retry.

The pin workflow proposes the source record, native inventory and shared
conversation files together after validating the protected upstream push.
For manual review, run `vx node scripts/vendor-conversation.mjs <checkout>`
on the exact source revision and repeat with `--check`. Pass the verified archive and
digest to `scripts/packaging/stage_assistant_web.py` with a fresh staging directory
and `--preview-pin <new-file>`. Confirm the source record and run the Windows
preview tests with `DCC_BUDDY_ASSISTANT_PREVIEW_ZIP` pointing to the same archive.

## Discovery and continuity

The Windows client owns a per-profile native loopback listener unless explicitly disabled. An isolated test client opts in. A running standalone service has priority while it owns the file lock. A second standalone process yields. Desktop can continue to serve its preview privately while it waits for the shared slot. Two seconds after a clean release at the latest under normal scheduling, Desktop attempts to publish its own listener. Slow legacy endpoint checks run outside the UI and async worker threads. Shutdown also cancels a pending takeover.

The [discovery contract](embedded-assistant-v1.md) is native only. A browser may not use the descriptor as an authenticated API. Each editor refreshes its grant against the exact registration and process. A closed or changed process cannot inherit a grant. An interrupted message is never resubmitted by discovery. A user may restore an unsent draft into a new empty session, then explicitly choose its project and attachments.

## Settings

The main workbench publishes a small, typed snapshot under `CUEMESH_HOME/data/assistant-preferences-v1.json`. Desktop and standalone service read that same file during a full refresh. A progress frame does not perform another file read. Writes are serialized and use atomic replacement. Only the main WebView may invoke the publisher.

| Field | Accepted values or behavior |
| --- | --- |
| `version` | Integer 1 |
| `theme` | Dark or light, with an explicit native host theme taking priority |
| `chatFont` | `codex-sans`, `antigravity-sans`, `crisp-medium` |
| `reasoningDisplayMode` | Hidden, minimal, steps only or expanded. Only public activity is eligible for rendering. |
| `dictationLocale` | Optional `zh-CN` or `en-US`. If the preferred language is missing, use an available local recognizer. |

Unknown versions and invalid presets leave the panel usable with its previous local behavior. Mode and reading size remain local to the panel. Code workspaces stay opt-in and scoped to one editor and grant. A record of a workspace never authorizes a file change. Account settings, credentials, raw reasoning, paths and process identifiers are excluded from this settings file. Model choice comes separately from the local CueMesh agent preference.

## Conversation and performance

Both surfaces use the same typography presets, composer controls and public transcript. The live final paragraph can update independently of earlier text, commands and media. A replacement, retry or final answer takes precedence over any intermediate fragment. Read-aloud and copy use only published prose.

The [Agent UI changes](https://github.com/try-auroraview/auroraview-agent-ui/commit/5a58534b578d307e6c70ad88758da0f605262d6c) avoid parsing immutable history again on each pending update. The [Qt integration](https://github.com/try-auroraview/auroraview/commit/623765c8d3b135501670a27f0909ce4db2c5c24e) lowers the hidden IPC timer frequency and restores the original interval on show. The [Unreal host](https://github.com/dcc-mcp/unreal-assistant/commit/906587f29680d1e08f259e11b68dcfcce383bd24) checks idle dock ownership at most five times per second. Each interactive request still checks the current editor. A timer interval or the browser's requested paint limit cannot establish a sustained presentation rate.

## Validation

The Windows library test `running_desktop_serves_native_requests_after_standalone_retires` starts two isolated listeners and retires the first. It verifies the new endpoint answers a real HTTP probe without creating a DCC session. The host SDK tests cover authorization loss, rejected stale sends and preference projection. For interactive acceptance use an isolated Gateway, a project-owned fixture and the exact dcc-cua window binding. Keep per-version evidence separate from the [earlier four-editor GUI acceptance](embedded-assistant-0.1.1.md).
