# Projects, Bots and the Library

DCC Buddy uses one project registry for the personal assistant and the Bots workspace. A project can exist without any conversations. Creating a project does not move the current chat. Select the project to start a new chat there. The server owns the folder, branch and worktree recorded on the session.

## Primary assistant

On a supported native desktop, ask the primary assistant to create a project or a specialist Bot in an ordinary text conversation. For example, ask it to create a project called **Lighting** or to list available runtimes and create a **Layout reviewer** on a selected runtime.

The assistant discovers capabilities in the current session. The following calls describe the supported request sequence. Availability depends on the active principal, workspace, session and runtime.

| Tool | Minimal input | Result |
| --- | --- | --- |
| `list_projects` | `{}` | Projects available to this assistant |
| `create_project` | `{"name":"Lighting"}` | A registered project with its own identity |
| `list_bot_runtimes` | `{}` | Authorized runtime templates, each with a `template_id` |
| `create_bot` | `{"name":"Layout reviewer","template_id":"<selected template_id>"}` | A new Bot with an assigned ID |

Use an exact template ID from discovery. A provider label, a model name and a detected executable are different things. If a creation response is lost, inspect the list before trying again. A new Bot does not automatically receive channel credentials, scheduled work or elevated permissions.

A regular text turn to the trusted local primary can carry the management grant. Scheduled, delegated, parallel, voice and cross-engine work cannot inherit it. An untrusted connection or missing host capability leaves these operations unavailable. The native main window manages its private connection internally. It never sends an owner credential to the renderer.

## Project menu

Open the folder control above the message box to review the project and branch. **Add outputs to Library** starts off. With a project selected, the switch applies to that project or worktree on the current connection. Without a project it applies to the current conversation. Opt in again after a connection change. Turning it off cancels eligibility for future registration and leaves earlier registrations intact.

Registration considers completed outputs from the original session, including supported file and media results. Draft attachments, attempted reads, raw command output, private thoughts and arbitrary text links are not evidence that the turn generated a file. Linked material may still appear in the active conversation. Embedded image data is not uploaded by this switch.

## Search and reuse

A main assistant with the desktop interface tool can call `control_desktop_ui` with the following input.

```json
{"action":"query_library","kind":"image","query":"chair","limit":10}
```

Pass the opaque item identifier from that response to the open action in the same authorized scope.

```json
{"action":"open_library_item","id":"<returned item id>"}
```

The desktop rechecks access before opening. A reference is a locator. It never authorizes arbitrary disk access. If the response is partial, report that more material may exist. For binary formats without a preview, return to the originating conversation.

## Service integration

The packaged desktop uses a private, operation-specific transport. The paths below describe the corresponding authenticated service contracts. A public loopback connection alone does not grant access. External integrations must use their own authorized service account. Never place credentials in a URL.

| Method | Path | Semantics |
| --- | --- | --- |
| GET | `/api/v1/personal/{id}/projects` | Page through the primary assistant's project registry with `limit` and `offset`. Check `can_create`. |
| POST | `/api/v1/personal/{id}/projects` | Submit only a project name. A matching existing registration can be reused. A conflicting directory returns a conflict. |
| GET | `/api/v1/library/items` | Search by `q`, `kind`, `project`, `project_id`, `session_id` and `agent_id`. |
| GET | `/api/v1/library/items/{id}` | Revalidate a single result with the original project and session filters. |
| POST | `/api/v1/library/items` | Register one completed turn's authorized output metadata in a bounded batch. |

Follow `next_offset` until it is null, including after a filtered empty page. Respect `partial` and `truncated`. Preserve the exact filters on lookup. Do not retry a scoped denial as an unfiltered request.

A registration identifies a completed run, its session and its agent. A bound session also requires its exact admitted project or worktree. The example assumes a bound project. Replace all angle-bracket values with real values returned for the same authenticated scope.

```json
{
  "session_id": "<session id>",
  "agent_id": "<agent id>",
  "run_id": "<completed run id>",
  "project": "<execution directory>",
  "outputs": [
    { "path": "renders/chair.png", "kind": "image" },
    { "path": "exports/chair.glb", "kind": "model3d" }
  ]
}
```

Send 1 to 64 records per request and at most 64 KiB of JSON. Output labels use forward slashes. Project paths are relative to the bound directory. Studio labels start with `/artifacts/`. A published Space can use `artifact://<id>` only when its author, job and project match. Do not include file bytes, tokens or the conversation text.

Check the returned `session_id`, `run_id`, `registered` and `skipped` fields. A matching repeat is idempotent. New registrations do not displace existing manual metadata. The account registry has a limit of 800 records. When full it reports skipped items.

## Message channels

Open the primary assistant's profile or the chosen specialist's channel menu. An outgoing webhook is a notification destination. Incoming messages need separate platform support and an explicit connection. An ordinary successful HTTP response may still contain a provider rejection. Only the provider's verified result can establish delivery. Saving a channel never sends a test message.
