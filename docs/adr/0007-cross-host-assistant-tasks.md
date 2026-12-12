# Cross-host Assistant tasks

Status: Proposed

## Context

An artist should be able to start a task in Maya, carry a reference to Houdini or 3ds Max, and check the result in Unreal from the same Desktop conversation. Each tool call needs a verifiable scene and instance even when the active window changes. A plan should be reviewable on a narrow DCC panel, and a completed write should explain how to undo it or recover from it.

CueMesh already owns conversations, Agent profiles, runs, and workflow execution. Desktop already shows specialist handoffs, scoped DCC selection, and structured run approvals. The embedded preview revalidates the full instance UUID and PID with Core and supplies a per-run `dcc_lock`. Its grants are scoped to one registration and its runtime is currently isolated. Workflow submission currently binds one instance. Cross-host execution needs a contract for each step's context and target, plus an adapter receipt for the effect. [Agent-led DCC setup](0005-agent-led-dcc-setup.md) · [Personal Agent boundaries](0006-personal-agent-workspace.md) · [Embedded Assistant contract](../embedded-assistant-v1.md)

## Decision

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

| Context | What travels |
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

### Example

1. In Maya A, inspect the selected mesh and identify the scene in the returned receipt.
2. In Desktop or the Maya panel, attach that receipt and a versioned interchange artifact to the task, then choose the Houdini instance.
3. Review a plan to inspect the import settings and build a test node network. Review the target and change before executing the write.
4. Open the task in Houdini. The panel shows the new receipt and its recovery action. Switch to Maya B; the Maya A and Houdini receipts retain their original targets.

## Delivery and acceptance

1. Verify one read-only scene or level call in each licensed host. Share the same verified UI bundle. Record the exact target, actual tool receipt, supported UI route, and missing Agent, Skill or adapter capability.
2. Prove one read-only handoff from Maya to Houdini and repeat the Maya A/B focus-switch check. Preserve the original receipt and verify the destination separately.
3. Add preview, approval and a single reversible write for a supported adapter. A/B isolation, changed scenes, cancellation, duplicate requests, and manual edits after the write need separate checks.
4. Extend the capability matrix to 3ds Max and Unreal writes and add cross-host recovery only for steps with proven recovery contracts. Validate the plan card, chat controls and receipt at narrow and wide sizes under the workstation's DPI settings.

The shared UI can open one task across surfaces, while each run keeps a verifiable host and permission scope. Extending the existing workflow contract requires per-step target validation and durable receipts. Native transactions can group local calls; multi-host recovery needs each host to independently validate and report its result.

## Host interaction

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
