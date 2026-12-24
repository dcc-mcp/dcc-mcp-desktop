# DCC Buddy virtual display integration

The right pane opens the virtual display monitor first. An explicitly selected local DCC keeps its existing live viewport. These paths have independent components and commands. The virtual tab carries neither a local process ID nor a local app selector. Following tool activity cannot switch an open virtual tab to the host desktop.

## Task startup

The locally tested launcher uses DCC-MCP CLI and the selected DCC-CUA executable. For new work it evaluates the route before starting processes.

```powershell
dccmcp --quiet --no-auto-gateway cua -- workspace-route --target new --provider private-x11
```

Require a successful planned virtual route, the private X11 provider, an explicit window binding and a separate host authorization. Reject any response that claims prior authorization, host pointer access or a fallback. An unrecognized command in an older runtime leaves this path unavailable. The existing local control switch is independent and defaults to off.

The runner creates a fresh Linux process and X server in an unprivileged, read-only container without network access, host display sockets or input devices. The host's existing windows retain their original identities. Running an application in a second host monitor would still share the user's input. The separate X server provides the input boundary. The tested application is Blender 5.1.1 under software OpenGL. Other applications require an approved isolated runtime and their own reviewed operations.

The dispatcher reports provider, actual runtime, PID, window ID, display and launch instance before acknowledging the challenge. Each decision uses the same bound DCC-CUA connection and a current exact-window observation. StageCut records only the authorized target. Loss of the application, source proof, control lease or recording must end the task without input retries.

## Monitor integration

See [the wire contract](private-display-protocol.md). A trusted launcher supplies the grant file at process startup. A missing source gives an empty list. The webview cannot supply a directory. Keep each grant file in its own restricted, user-owned directory and invalidate it before closing a session.

The workbench selector builds the account discriminator with JSON.stringify on the pair of canonical CueMesh endpoint origin and account identifier. The local anonymous profile is local. Authenticated profiles use the same account identifier as model preferences. Workspace selection uses the worktree path, then the project directory. Session selection uses the CueMesh conversation ID. The launcher's grant must match the complete tuple. Changes of endpoint, token, thread or workspace dispose the old reader. A replacement source with the same numeric PID or window ID requires its own launch instance. When a showcase launcher explicitly sets both DCC_BUDDY_PRIVATE_DISPLAY_GRANTS and DCC_BUDDY_PRIVATE_DISPLAY_SCOPE, private_display_scopes acts only as a process-level showcase fallback when no CueMesh thread scope is active; it does not isolate in-process context switches by itself.

The isolated viewer is available through the desktop executable with --virtual-monitor. It loads the same component as the right pane under a fresh profile. The two launcher variables DCC_BUDDY_VIRTUAL_MONITOR and DCC_BUDDY_PRIVATE_DISPLAY_GRANTS identify the instance and authority. The isolated viewer uses local, isolated and the fresh instance ID as its three scope fields. It has access only to the three private display commands. Test automation sets DCC_BUDDY_MONITOR_PASSIVE to 1 on Windows. The new viewer stays nonfocusable, ignores host pointer events and exits on unexpected activation.

A recording-enabled grant may expose pause, explicit takeover, handback and three inspection angles of a verified Blender assembly. Ownership changes appear only after host acknowledgment. A failed or ambiguous view never receives a second click. Human inspection uses fresh DCC-CUA observations in the private display. No local pointer, keyboard, global focus or topmost operation is requested.

## Skill discovery

On desktop, listing and reading use the same native roots. DCC_MCP_SKILL_PATHS provides ordered, absolute process-scoped roots. DCC_MCP_DISABLE_DEFAULT_SKILL_PATHS set to true limits the scan to these roots. The native catalog requires a readable nonempty SKILL.md. A visible tools.yaml badge means that a definition file exists. The caller must still verify actual registration, identity and execution with the selected host. Trial actions put a reference into a draft and leave sending to the user.

The reference workflow uses reference-to-dcc, image-to-dcc-geometry and dcc-model-quality. An uncalibrated image supports measured editorial decisions and parametric construction. Only calibrated views with sufficient independent coverage qualify for the visual hull path. A tool receipt for a mesh checks the declared interchange properties. Lighting, shading, clearances and the editable scene need independent host evidence.

## Verification scope

The monitor component has been exercised through its Windows release host with a real isolated Blender application. Tests include malformed, missing and expired grants, differing credentials and sessions, duplicate and stale command submission, concurrency, channel replacement, wrong targets and same-sequence revocation. The full workbench layout and arbitrary host applications require separate live validation. No browser automation is required by these tests.

The local artwork source remains the DCC Buddy pin and digest set in [the gateway integration record](cuemesh-service-directory.md). All added controls reuse the desktop semantic tokens and existing language catalogs.