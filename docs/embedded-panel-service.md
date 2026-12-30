# DCC Buddy embedded panel service

Desktop and the standalone service publish the same [native broker](embedded-assistant-v1.md).
The owner of the profile's existing loopback endpoint also distributes one reviewed web
release on that listener. Static downloads carry no session or browser grant.

## Windows activation

The Windows installer owns the `dcc-buddy` scheme. A bare `dcc-buddy://launch`
opens Desktop or restores its existing window. An editor may send a complete hint
when the local service is missing, for example
`dcc-buddy://launch?dcc=maya&instanceId=3afabc19-ac34-418b-8b24-d57b211d3caf&dccPid=18436`.
The supported editor keys are `maya`, `houdini`, `3dsmax`, `blender` and `unreal`.
The instance is a lowercase canonical UUIDv4 and the process ID is a positive
32-bit decimal integer. Unknown fields, extra arguments, fragments and incomplete
or duplicate identities are rejected before opening the profile.

The hint requests background startup. The running owner receives only a fixed
activation intent over its control pipe. It keeps the current selection, draft
and agent. A panel can start a new conversation only through the verified native
bootstrap and a fresh live instance check. A URL cannot grant access to a scene.
After a successful connection, quitting Desktop leaves the panel waiting for the
next owner. No recorded prompt, attachment, input or approval is resubmitted.
Use `DCC_BUDDY_LAUNCH_DESKTOP=0` in the editor environment to disable automatic
activation. Standalone hosts keep their separate service policy.

Windows release packaging stages the [pinned archive](assistant-build-pin.json)
next to the executable. To verify a local input before bundling, run
`vx python -I -B scripts/packaging/windows_assistant.py --archive <zip>` and
pass `--config src-tauri/tauri.windows-release.conf.json` to Tauri.
After bundling, run `vx python -I -B scripts/packaging/windows_assistant.py --verify-bundles <bundle-directory>`
with 7-Zip available. The check extracts the resource from both installers and
compares the complete file digest to the approved ZIP.

## Workbench ownership

The [shared web build](https://github.com/dcc-mcp/dcc-assistant/pull/29) is the
trusted outer document. A linked session embeds the same personal workbench as
Desktop from the local CueMesh origin. The host checks both listener owners,
the current process and instance, the reviewed web digest and the parent origin.
The inner frame gets a narrow input channel for project selection, dictation and
explicit file or scene actions. Available operations are negotiated per frame.
Desktop continues to own settings, model selection and the runtime. Standalone
deployments use the same outer archive with the built-in conversation surface.
On supported Qt hosts the [host SDK](https://github.com/dcc-mcp/dcc-assistant-host/pull/16)
can prepare a missing cache on a worker and mount it inside the open panel.
No editor restart or registry update is needed when the service port changes.

## Runtime, chat and call settings

The workbench gets the current agent's model list from CueMesh. An explicit
list in the agent manifest wins over runtime discovery. A local Claude runner
can opt into its configured catalog with `discover_models: true` and no fixed
`models` entry. The model picker writes changes using the current agent revision.
Visible clients reconcile that choice on their next normal refresh. Session-only
ACP options remain scoped to their runtime session.

The engine list and the model list answer different questions. A runner can
serve a new conversation even when it cannot take over an existing one. For a
linked frame, check the exact runtime, host PID and full instance ID with
`GET /api/v1/agents/{id}/dcc-runtime` before creating a new thread. The response
does not grant tool access. Dispatch rechecks the registration and gateway
permissions. A failed or stale request keeps the old draft. The text-only
cross-engine route cannot receive a DCC binding or its attachments.

Call execution settings affect the next task after confirmation. Speech model
and voice changes require a new connection. A configured speech model may be
shown before the upstream service confirms its identity. Dictation uses a
separate transcription runtime. Changing a call preference must never redial
or submit a task automatically.

## Reply actions

File links reveal a verified project file or the current Maya scene in the
file manager. They do not execute the file. A Maya object link is valid only
for a unique transform in the same scene and the currently registered process.
After a click, the broker verifies the file and registration, makes one
selection request, then checks the resulting selection separately. Ambiguous
names, expired grants, stale views and missing evidence leave no retryable
write in the queue. Other hosts advertise only the actions they implement.

See [stage-specific skill shortcuts](stage-skill-shortcuts.zh-CN.md) for
team defaults and local preferences. A shortcut only prepares a draft.

## Host SDK integration

1. Read the existing native `assistant-v1.json` descriptor. Validate version 1 and the exact
   `http://127.0.0.1:<port>/assistant/v1` endpoint. Connect directly with proxies and
   redirects disabled. Send no credentials or cookies on static requests.
2. Append `/ui/{sha256}/bundle.zip` to that endpoint. Use the 64 lowercase hexadecimal
   characters of the SDK's independently reviewed archive pin. Require HTTP 200 and a
   ZIP response bounded by the pinned byte count (at most 32 MiB). Verify the length and
   SHA-256 of the bytes that will be consumed before opening the archive. Apply the
   SDK's own file inventory and extraction checks.
3. Serve the verified files through AuroraView's trusted local asset origin. Attach the
   narrow host bridge only to the verified document on that origin. Never attach a bridge
   to a loopback URL or trust a hash learned from the listener. Keep identity, grants and
   native calls in the DCC process.
4. Send native operations only to the original `POST /assistant/v1` endpoint. Its peer PID,
   user, complete DCC instance, registration and bearer grant checks remain in force.
   Requests with `Origin`, `Cookie` or `Sec-Fetch-Site` cannot bootstrap a session. A broker handoff
   requires fresh discovery and authorization. Never replay a write after a lost response.

## Read-only routes

The base path is `/assistant/v1/ui/{sha256}/`. Each path below requires an exact GET.

| Relative path | Response |
| --- | --- |
| `index.html` | Generated inert HTML with an empty `root` and the pinned relative stylesheet. No mount script, commands or instance data. |
| `host.js` | Reviewed host module bytes. |
| `assets/<name>` | Only the exact public keys and media types in the [compiled inventory](../src-tauri/src/embedded_assistant/preview-current.json). |
| `bundle.zip` | The original verified archive, byte for byte, as `application/zip`. The ZIP retains its original HTML and notices. |

Send one exact `Host: 127.0.0.1:<port>`. Requests with cookies, authorization, proxy
authorization, body framing other than zero length, foreign origins or cross-site fetch
metadata receive 403. If present, `Origin` must match the exact HTTP origin and
`Sec-Fetch-Site` must be `same-origin` or `none`. There is no CORS grant. Other methods,
including HEAD and OPTIONS, receive 405. Queries, absolute URLs, alternate encodings,
traversal, unknown names, wrong hashes and unavailable releases receive 404.

Panel responses use `Cache-Control: no-store`, `nosniff`, `no-referrer`, same-origin resource
policy and frame denial. The loopback document's CSP permits only local styles and
images. It disables scripts, connections, base URLs, forms and framing. Opening the
HTTP document alone displays an empty mount point. The service exposes no preview RPC,
native proxy, filesystem root or assistant credentials.

## Installation and lifetime

The broker selects the first nonempty explicit setting, then the installed default if
neither setting is present.

1. `DCC_BUDDY_ASSISTANT_PREVIEW_ZIP` retains its existing Desktop preview behavior.
2. `DCC_BUDDY_ASSISTANT_WEB_ZIP` selects a ZIP without opting into a preview window.
3. `dcc-assistant-web.zip` beside the running Desktop or service executable is the installed default.

An invalid explicit choice disables panel delivery for that listener. There is no search
of the working directory, fallback to an older archive or extraction to a served directory.
The [build pin](assistant-build-pin.json) and compiled inventory must agree on the exact
archive digest. An older build with the same version string is ineligible. The native
preview keeps its existing compatibility pins.

A background worker reads one bounded snapshot when the broker takes ownership.
Only static requests wait for verification. The native listener remains available even
if the ZIP is missing or rejected. Archive length, SHA-256, entry count, path and type
allowlist, expansion limits and individual file hashes use the preview verifier.
The served ZIP and files share that snapshot until the listener restarts. Deploy a
new pin pair and matching SDK pin together, rebuild the broker and restart it with
the matching ZIP. Static requests never refresh the standalone idle timer.

## Headless verification

Run the Windows library tests from the Desktop repository root with a reviewed
`DCC_BUDDY_ASSISTANT_PREVIEW_ZIP` or `DCC_BUDDY_ASSISTANT_WEB_ZIP`. A library-only
checkout without staged sidecars can set `TAURI_CONFIG` to
`{"bundle":{"externalBin":[]}}` for this test process only.

```powershell
vx cargo test --release --locked -p dcc-mcp-desktop --lib --features assistant-service --manifest-path src-tauri/Cargo.toml embedded_assistant
```

The panel tests cover both listener roles, the route and header policy, pin mismatches,
and missing or invalid sources. With the current archive they also compare the downloaded
ZIP and every public asset with their pins after replacing a temporary copy on disk.
The replacement changes only a ZIP timestamp. All public assets still match, but a
fresh listener rejects the changed archive digest.
