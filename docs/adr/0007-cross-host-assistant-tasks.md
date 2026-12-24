# DCC Buddy cross-host tasks

Status: Proposed

The proposal covers a shared task, per-step approvals, writes and recovery.
The implemented v1 subset exchanges a read-only reference between two
independently authorized instances. See the [operator guide](../embedded-assistant-handoffs.md)
for deployment, the two Maya workflows and the GUI checks still due.

## Context

An artist should be able to start a task in Maya, carry a reference to Houdini or 3ds Max, and check the result in Unreal from the same Desktop conversation. Each tool call needs a verifiable scene and instance even when the active window changes. A plan should be reviewable on a narrow DCC panel, and a completed write should explain how to undo it or recover from it.

CueMesh already owns conversations, Agent profiles, runs, and workflow execution. Desktop already shows specialist handoffs, scoped DCC selection, and structured run approvals. The embedded preview revalidates the full instance UUID and PID with Core and supplies a per-run `dcc_lock`. Its grants are scoped to one registration and its runtime is currently isolated. Workflow submission currently binds one instance. Cross-host execution needs a contract for each step's context and target, plus an adapter receipt for the effect. [Agent-led DCC setup](0005-agent-led-dcc-setup.md) · [Personal Agent boundaries](0006-personal-agent-workspace.md) · [Embedded Assistant contract](../embedded-assistant-v1.md)

## Implemented boundary on 2026-12-12

An artist may compare two versions of Maya or compare Maya with an Unreal
level without giving either editor control of the other. The broker keeps
each conversation and its tools bound to the original process. Moving
focus, selecting a label or receiving a packet grants no additional access.

### Delivery and use are separate decisions

1. The native client obtains a grant for its own Windows user, PID, DCC type
   and full registered instance UUID. After negotiating `handoffVersion: 1`,
   it requests that version in `getSnapshot`. Older clients can continue
   using ordinary turns. The broker lists only recently advertised peers.
   A target's random `id` selects one grant generation. Neither the PID,
   the short display suffix nor the full instance UUID substitutes for it.
2. The sender chooses `handoffTargetId` in an idle session. The broker
   reads the **sender's** allowlisted scene or level summary at send time.
   It records the explicit note, summary, capture time and both identities.
   It rechecks the registrations and target grant before publishing a
   locator. A rejected publication removes its newly indexed record on the
   normal error path. The index and in-memory inbox have no shared crash
   transaction.
3. The recipient explicitly selects `handoffId` and sends a local turn.
   The broker resolves the record and verifies its digest, both identities,
   live registrations and grant lifetime. The runtime treats the snapshot
   as untrusted reference data. Both `dcc_lock` and `gateway_session` remain
   the recipient's full UUID. The next ordinary turn omits the reference
   unless the recipient selects it again.

The [composer](../../src-tauri/src/embedded_assistant/composer.rs) makes
the two selection fields mutually exclusive. Outbound turns accept a
nonempty note up to 2,048 UTF-8 bytes after trimming. They exclude Skills,
conversation references, files and images. Inbound turns may add one local
Skill and local text attachments. They exclude images and conversation
references. The receiving runtime never writes those attachments back to
the source record. The broker exposes no general tool call through `@`.

### A locator carries no authority

The [broker](../../src-tauri/src/embedded_assistant/handoff.rs) stores the
full packet in the sender's partition of the local context index. Production
uses `context/embedded-v1.sqlite3` under the broker's CueMesh home.
The recipient inbox holds a locator, display fields, source and target
identities and a SHA-256 digest. Polls return an empty `note`. The native
`readContext` key has four fields.

| Field | Meaning for a handoff |
| --- | --- |
| `clientId` | Full instance UUID of the sender |
| `contextId` | Sender's conversation ID |
| `recordId` | Handoff UUID, also returned as `handoffId` |
| `kind` | Literal `handoff` |

The [history layer](../../src-tauri/src/embedded_assistant/history.rs)
derives the owner partition from the bound registration.
`searchContexts` is owner-scoped. A cross-owner read requires the matching
inbox entry for this particular recipient grant and the exact locator.
The web turn supplies only the selected ID and its local composer fields.
It cannot inject a snapshot, open the source conversation or search the
sender's other records.

An advertisement lasts 30 seconds. A grant lasts up to 30 minutes. A
reference can be reused for up to 10 minutes, capped by both grants.
The broker allows eight grants, up to seven targets, 16 active inbox entries
per recipient and 128 delivery receipts per sender grant. Revoking either
grant, losing its registration or restarting the broker prevents reuse.
The mailbox does not migrate to a replacement grant, even for the same PID
and UUID. Expiry limits future resolution. It does not erase an already
submitted prompt or the sender's indexed record.

### What the evidence establishes

| Evidence | Interpretation |
| --- | --- |
| Source tool receipt | The Gateway verifies the full UUID. Only a basename, count, entity label, `request_id`, tool and validated optional revision, units or up axis enter the scene projection. An absent session count is `null`. The source scene can change after capture. |
| Delivery receipt | `delivered`, `handoffId` and `sha256` identify the published packet. A retry with the same request ID, destination grant, source session and trimmed note returns the same receipt. Delivery does not create a recipient run. |
| Recipient run receipt | The recipient's own `runKey` identifies a separate local run. Check terminal status and the local tool receipt before claiming a successful inspection. A digest cannot attest to asset transfer, a scene write or an undo transaction. |

The [broker tests](../../src-tauri/src/embedded_assistant/handoff/tests.rs)
exercise both sends, a local Core recorder, an in-memory index and a
receiver-side HTTP recorder. Maya 2022 → Maya 2024 keeps the Maya 2024
binding without an automatic pre-read. Maya 2022 → Unreal pre-reads the
target level only when the local level Skill is selected. The tests also
cover replay against a different grant, revocation, stale registration,
attachment conflicts and an ordinary follow-up turn.

The offline run passed six broker tests and seven [Gateway](../../src-tauri/src/embedded_assistant/gateway.rs)
and [projection](../../src-tauri/src/embedded_assistant/gateway/handoff_projection.rs)
tests using a local CueMesh persistence override. It bypassed the native
TCP peer check and stopped before provider execution. This result does
not certify a release kit, a later dependency lock, live DCCs, model
responses or the two-panel GUI. The [host acceptance record](../embedded-assistant-host-acceptance.md)
tracks separate host observations.

File export, transfer, import, unit conversion and recovery remain manual
studio procedures. A local text excerpt is input to a single turn. A plan
described in chat carries no execution approval. Cancelling a local run
cannot recall a delivery or undo an edit.

## Proposed extension beyond the read-only protocol

The diagram and remaining sections describe a future design. Shared task
history, cross-host execution, plan approval and recovery each require
their own implementation and acceptance evidence.

```mermaid
flowchart LR
  UI["Desktop and AuroraView panels<br/>Shared dcc-assistant"] -->|"Task, context selection, approval"| CM["CueMesh<br/>Conversation, plan, runs"]
  CM <-->|"Prompt, plan proposal, progress"| ACP["ACP agent runtime"]
  CM -->|"Validated step and bound instance"| MCP["DCC-MCP Core and Gateway"]
  MCP <-->|"Typed action and native receipt"| Host["Maya · Houdini · 3ds Max · Unreal"]
  MCP -.->|"Exact-window UI actions where needed"| CUA["DCC-CUA"]
  CUA -.-> Host
  CM -->|"Replayable run and step events"| UI
  CM -.->|"Progress keyed to the executing instance"| Buddy["Agent Buddy<br/>Presence and visual feedback"]
```

### Carry context through the task

Keep one task conversation in CueMesh. Each step gets its own run and resolves one exact host registration. The user may open the task from another panel, choose a destination explicitly, and continue from its results. Existing runs keep their original target. Display the source and destination before a handoff and record them in the receipt.

| Context | Proposed transfer, subject to approval |
| --- | --- |
| Conversation | Task goal, selected messages, earlier step receipts, and links to the original conversation. |
| Scene | Host type, full instance ID, scene identity, selected native object IDs, and a snapshot or revision when the adapter can provide one. These references retain their source host and scene. |
| Assets | A reference to an approved attachment or output artifact with a version or digest, its format, and relevant interchange metadata such as units and axes. The receiving adapter resolves its own assets and object IDs. |

Resolve live context when the user submits or approves the relevant step. The adapter checks the scene identity and expected object state again just before a write. If the scene changed, show the changed target and offer to refresh the plan. When an adapter cannot verify a required precondition, the step waits for a fresh selection or read. Native code keeps grant tokens and resolves access to approved artifacts. The transferred context carries the approved references.

### Plan and execute with existing contracts

The Agent proposes the plan through ACP. CueMesh validates the proposed steps against the Gateway directory and the registered tools and Skills. The plan card shows dependencies, exact target, expected effect, and reversibility for each step. Desktop uses the existing structured approval route for actions that need user review. Approval is tied to the approved plan revision and parameters. A changed target or effect requires a fresh decision. Local TCP connection has its own identity check and needs no interactive confirmation.

Start with the existing coordinator and advertise each host's verified capabilities. Offer a specialist when its profile, runtime, and tool bindings add a needed capability. A Skill can provide instructions. The instance grant and tool manifest determine which operations may execute. Reuse existing CueMesh workflow runs and event cursors, extending their target binding from the submission to individual steps. The panel can show a short active-step card and expand the plan on demand; Desktop can show the full workflow.

The execution side calls a typed DCC-MCP action on the host's owning thread. Use DCC-CUA for bounded UI actions, bound to the exact PID/HWND. The Action Buddy integration can consume the validated step and report action progress or an outcome through this execution boundary once its API is confirmed. Agent Buddy displays presence and progress from the same events. Its focus and cursor effects are presentation cues; the broker owns target selection and the native receipt confirms the result.

### Make Undo a host capability

Record a receipt per write with its instance and scene, the applied effect, relevant before and after state, and the adapter's verified recovery option. Keep the undo reference native and scoped to that receipt.

| Adapter capability | UI behavior |
| --- | --- |
| Verifiable native transaction | Offer **Undo this step** when the original instance and scene still match and the expected transaction is still at the head of the undo history. Verify the scene again after undo. |
| Reversible operation with a guarded compensating action | Show **Revert this change**, its target, and its effects. Execute it only if the preconditions still match. |
| Checkpoint or external artifact | Offer to restore the checkpoint or revert the specific artifact version if the original is available. Explain any newer edits that would be affected before restoring. |
| Unknown or irreversible effect | Show the applied or uncertain outcome and the available recovery information. |

Cancellation stops queued work and requests interruption of active work. Completed steps remain visible. Recovery across hosts follows dependency order in reverse and reports each step separately. A disconnected request uses its existing request ID to reconcile with the host before a retry. Manual edits, a new scene revision, or an uncertain effect can block recovery of one step while leaving the other receipts intact.

### Future example requiring a write-capable adapter

1. In Maya A, inspect the selected mesh and identify the scene in the returned receipt.
2. In Desktop or the Maya panel, attach that receipt and a versioned interchange artifact to the task, then choose the Houdini instance.
3. Review a plan to inspect the import settings and build a test node network. Review the target and change before executing the write.
4. Open the task in Houdini. The panel shows the new receipt and its recovery action. Switch to Maya B; the Maya A and Houdini receipts retain their original targets.

## Proposed delivery and acceptance

First verify both current read-only routes in licensed editors using the
[deployment checklist](../embedded-assistant-handoffs.md). Check the original
and receiving UUIDs across a focus change. Revoke a grant and confirm a
fresh grant cannot replay the old locator. Record these results separately
from the following milestones.

1. Verify one read-only scene or level call in each licensed host. Share the same verified UI bundle. Record the exact target, actual tool receipt, supported UI route, and missing Agent, Skill or adapter capability.
2. Prove one read-only handoff from Maya to Houdini and repeat the Maya A/B focus-switch check. Preserve the original receipt and verify the destination separately.
3. Add preview, approval and a single reversible write for a supported adapter. A/B isolation, changed scenes, cancellation, duplicate requests, and manual edits after the write need separate checks.
4. Extend the capability matrix to 3ds Max and Unreal writes and add cross-host recovery only for steps with proven recovery contracts. Validate the plan card, chat controls and receipt at narrow and wide sizes under the workstation's DPI settings.

Opening one task across surfaces would require per-step target validation and durable receipts. Each host would have to validate and report its own recovery result.

## Proposed host interaction

Package one composer, transcript, plan card and receipt layout. Let the owning native host select a presentation from the shared package. Apply the host's palette and context terminology with design tokens. Receive available actions from the same capability contract that authorizes execution. Keep the layout responsive to logical panel width. In the narrow layout, keep the current target, primary action and input visible, with secondary actions grouped under the menu.

| Surface | Context shown first | Candidate actions once the host advertises the capability |
| --- | --- | --- |
| Maya | Scene and Outliner selection | Read the scene, inspect selected nodes, inspect reference links |
| Houdini | HIP file and selected node path | Inspect a network, review node parameters, check outputs |
| 3ds Max | MAX scene, selected objects and layer | Inspect selection, hierarchy and modifier stack |
| Unreal | Current level, selected Actors and assets | Inspect the level, selected Actors or asset dependencies |
| Desktop | Task and its participating instances | Review the whole plan, compare receipts, choose the next host |

Preserve the same keyboard and attachment behavior across surfaces. Keep labels and action states legible with each palette. A host can advertise only read-only actions while the adapter's write or recovery support is still under acceptance.

### Product references

- Autodesk Assistant for Maya puts scene analysis and starter prompts in the host. It makes writes a separate capability and previews the proposed change. Use the same progression from a one-click read to a reviewable plan in the shared panel. [Autodesk Assistant for Maya](https://help.autodesk.com/cloudhelp/2027/ENU/Maya-Assistant/files/MAYA_ASSISTANT.html)
- Unreal Assistant can select an external ACP agent inside the editor. Keep agent selection in the shared session contract, and put the current level and Actor context first in the Unreal panel. [Unreal MCP in Unreal Editor](https://dev.epicgames.com/documentation/unreal-engine/unreal-mcp-in-unreal-editor)
- Adobe UXP lets the host control docking and treats requested panel sizes as preferences. Measure the actual available logical width and check each host at native display scaling. [Adobe UXP panel sizing](https://developer.adobe.com/uxp/migration-center/uxp-for-cep-devs/technical-migration-guide/)
