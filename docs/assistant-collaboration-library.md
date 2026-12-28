# DCC Buddy Collaboration and Library actions

[Projects, Bots and the Library](./project-and-output-api.md) covers opt-in output registration, scoped discovery and primary assistant tools.

Desktop exports `ASSISTANT_ACTIONS`, `AssistantActionParams`, `isAssistantAction`, `handleAssistantAction` and `navigateCollaborationInbox` from [desktopActions.ts](../src/windows/main/assistant/desktopActions.ts). The surface dispatcher supplies the original `ClientSurfaceActionEvent` and owns delivery of the returned JSON to that request's authenticated caller. Unrecognized actions return `null`. Keep titles, source and project names, IDs, counts, and results out of the general client snapshot.

Desktop registers these actions in the [interface catalog](../src/lib/interfaceActionCatalog.ts). A request must include the active snapshot's `clientId` as `targetClientId`, the lead agent, the current session, and a recent creation time. Desktop drops responses after a stream disconnect, account change or workspace replacement. The action result endpoint correlates each response using `actionId`, `seq` and `action`. The server requirements below apply to live calls.

## Inputs

| Action | Required | Optional |
| --- | --- | --- |
| `get_collaboration_state` | None | `source`, `project` |
| `list_collaboration_items` | None | `source`, `project`, `kind` (`inbox`, `task`, `review`), `offset`, `limit` |
| `open_collaboration_item` | `id` | `source`, `project` |
| `query_library` | None | `project`, `threadId`, `kind`, `query`, `from`, `to`, `offset`, `limit` |
| `open_library_item` | `id` | `target` (`preview` by default or `origin`) |

Requests use camelCase fields. Unknown fields and invalid input return `invalid_params`. Pages default to 20 rows starting at offset zero. Limits range from 1 to 100. Each read is fresh. `total` and `nextOffset` describe the filtered Desktop result set. A null next offset ends that set. `truncated` warns when an upstream list reached its request limit. Concurrent writes can change subsequent pages.

### Collaboration

Use an exact tracker ID or `local` for personal issues. A project name alone can match multiple sources. Use `source` with `project` to select one. Reads default to the current Collaboration selection. Specifying a source resets the project to `all` unless supplied. State includes enabled sources, health and check times, selected source and project, project counts, task, review and inbox counts, and the time Desktop fetched the data. The server's global project and inbox totals never stand in for scoped counts.

Tasks are the managed issues shown in the work list. Reviews are linked PRs. The inbox contains tracker attention, approval and failed-run entries. Opening an ID resolves it again against the authorized data and any explicit filters. It selects the task drawer, focuses the requested review or isolates the inbox entry on the work rail. Opening an approval does not approve or execute it. The separate external import queue is outside these read actions.

### Library

`project` uses the exact Desktop worktree or project directory, or the project ID supplied by Magpie. `threadId` identifies a Desktop thread. Use a kind from `OutputAssetKind` such as `image`, `video`, `model3d` or `space`. The time range includes `from` and excludes `to`. Dates use UTC midnight or ISO timestamps with an explicit timezone. Unknown timestamps sort last and do not match date filters. Results include a stable reference, title, kind, source (`indexed`, `magpie`, `thread`), timestamp, project, thread ID and origin availability. Paths, signed preview URLs, prompts and snippets stay inside Desktop.

For a recent render, query the project and `kind: "image"` with `limit: 1`, then pass the returned ID with `target: "origin"`. An unbound Space has no originating thread. Desktop never infers one from a matching project or title. Item references are account and agent specific and convey no authority. Every open rebuilds the authorized index. The native path check confines local files to the originating project, including after resolving links. CueMesh also enforces its own stream roots and file types. Desktop never launches an OS handler or fetches an arbitrary external link on an assistant's behalf.

## Result and permission boundaries

- `ok` indicates a completed read or a Desktop navigation with a resolved target. It makes no claim that a renderer finished. `empty` indicates a successful read with no matching rows on that page.
- `denied` covers a missing or mismatched caller, unknown or disabled source, withheld reference or forbidden resource. `disconnected` covers offline or failed reads. `stale` rejects changed credentials, connection or active session.
- `missing_file`, `origin_unavailable`, `unsupported` and `unavailable` distinguish preview failures. A missing origin never silently opens a preview.
- The dispatcher must enforce a current authorized invocation and correlate the result to its request. Desktop also requires the active live lead-agent session, a matching account and endpoint, and a current roster revision. Credentials and raw HTTP errors never enter action results.
- Desktop maps Collaboration to the `work` rail and Library to `files`. Route the legacy `inbox` alias through `navigateCollaborationInbox()` to select the attention tab.

## Connection and tool discovery

The embedded service uses the exact revision in `src-tauri/Cargo.toml`.
The [linked router test](../src-tauri/tests/surface_action_results.rs) checks that
its action stream supports window bindings. A user-selected endpoint can be
older than the embedded service.

For a compatible service, call `control_desktop_ui` with flat arguments such as
`{"action":"query_library","kind":"image","limit":10}`. Check
`get_workspace_environment.availableUiActions` first. A current authorized
caller can also receive `collaborationState` there. Keep these rows out of the
general snapshot and the public action-result cache.

The shared tab list contains up to 20 positions and their kinds. The IDs
change with tab order and cannot be used as Library references. Local titles,
paths and resource URLs stay in the view. Use a scoped query for a stable
reference. A failed report can carry a specific diagram status with
`diagramRenderingVerified: false`. A failed theme save returns
`theme_persistence_failed` and `saved: false`.

Desktop includes its random public `clientId` when opening the action stream.
A service with targeted dispatch returns an ephemeral `x-cuemesh-surface`
header. Desktop keeps it with that stream in memory, uses it for state and
receipt POSTs, and discards it on disconnect. A private event must match the
window, agent and session. The service requires exactly one matching consumer.
Delayed responses from a replaced stream cannot authorize a new request.
The server returns an unconfirmed outcome on timeout. Do not repeat mutations
automatically.

## Legacy CueMesh dependency

The following compatibility notes apply to `dcc-mcp/cuemesh` revision `5f3c0fefc73c095c618aee85fd731ca15a396dbd` before targeted streams.

- The environment tool returns the desktop action catalog, theme preference and effective theme. The linked server accepts up to 64 catalog entries and 24 supported action IDs. The [reviewed list](../src/lib/cueMeshSurface.json) contains the operations supported by both Desktop and `control_desktop_ui`. On a dependency change, check the automation tool schema and run [the router tests](../src-tauri/tests/surface_action_results.rs) against the linked version. The catalog retains the scoped handlers with `currentlyAvailable: false` and a reason until the server can dispatch them.
- The HTTP surface routes accept `trackers`, `inbox` and `files`. The automation navigation enum includes `files` for Library and omits both Collaboration aliases. The provider tools in `automation_mcp/tracker_connections/tools.rs` have a separate contract. `list_collaboration_providers` discovers permitted connections. Its companion `list_collaboration_items` takes a verified provider handle and a limit up to 50, and returns the first page of GitHub issues or ShotGrid tasks. `get_collaboration_item` reads a Multica issue. These tools cannot supply the Desktop selection, combined inbox or review list. Never pass the Desktop filter object to the similarly named provider tool.
- The action stream broadcasts events without a target client. HTTP readers can fetch a recorded result by action ID, while the control tool returns the sequence and subscriber count without the action ID or result. A dispatch with zero subscribers produces no receipt. The service rejects mismatched sequences, action names and results over 64 KiB. Desktop reports `result_too_large` without forwarding a partial page. Retry a read with a smaller limit.
- Legacy live calls cannot use the five scoped actions. Do not substitute a broadcast, a provider connection or a cached desktop snapshot for that authorization.
- The current Desktop tracker reads are bounded to 200 issues, 150 PRs and 50 inbox entries. The global Library endpoint clamps to 300 outputs and scans the 40 most recent sessions for message references. Magpie lists up to 200 summaries and supplies no session ID. Neither global Library source has a continuation cursor. Additional thread media comes from live loaded turns. A full historical search needs server pagination and authoritative origin metadata.
- The optional Studio Bridge owns legacy `/artifacts/...` media and workspace file previews. The pinned CueMesh server serves allowed local files via `/api/v1/files/stream`. An absent Studio Bridge can leave legacy references unavailable even when their source conversation exists.
