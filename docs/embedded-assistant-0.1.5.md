# DCC Buddy 0.1.5 integration preview

The reviewed [web revision](https://github.com/dcc-mcp/dcc-assistant/commit/75c0b23ab259bb20c20b8572b69f12a89fe16bda) builds **dcc-assistant-web-0.1.5.zip**. Its SHA-256 is `359c3cb7a74d47ee159374e0f22d1c0b0f08036abfe11e4f459546f80b050c6b`. The web version and the desktop executable version are independent. Earlier preview bundles have separate byte and asset manifests.

## What ships together

| Surface | Reused implementation | Host responsibility |
| --- | --- | --- |
| Desktop conversation and DCC panel | [Agent UI controls](https://github.com/try-auroraview/auroraview-agent-ui/commit/baa2b9ddaaef5e89f60fe05b3ce0a4e759fa3c12), public transcript, gallery, streaming text and reply actions | Select an authorized transport, expose only supported actions, own editor focus |
| Desktop preview | The exact ZIP, verified again against its per-file allowlist | Pin an explicit DCC process and registration before opening |
| DCC Buddy host kit | Identical verified content, local asset protocol and restricted native bridge | Provide current process identity, navigation lifecycle and a host-specific adapter |
| Standalone service | Same Rust broker, scene receipts, local folder picker and Windows dictation engine | Resolve a live Gateway, provide the model runtime and shut down with the owner |
| Browser and mobile | Portable transcript and composer contracts | Require a separately authorized remote transport. They cannot open a workstation folder through the preview endpoint |

Both installations use the same local discovery contract. Each DCC verifies the selected process, registration and current document. HTTP is restricted to loopback. Desktop settings are the place to choose the local agent model. A new private conversation inherits the saved model only when the provider advertises it. Session credentials, file capabilities, management actions and raw private reasoning stay outside the shared UI.

## Interaction checks

- In a narrow panel the header holds identity, connection, a new conversation action and reading preferences. Enter follows the host profile. An IME confirmation stays in composition. Files, reference images, @ mentions and Skill selection remain available from the plus menu when direct buttons are folded.
- Code mode works with no folder. A native chooser grants one session a local folder handle. The web surface sees an ID and label. The provider receives at most 48 filtered entry names from the first 256 directory entries. It cannot infer file contents or write permission. Removing a project, changing the grant or replacing the directory invalidates further use.
- A microphone appears only for a compatible native transport and installed recognition language. Listening starts on a user gesture. Finish appends the final transcript to the draft. Cancel discards it. Reading an answer aloud selects only an available local voice. Realtime calls remain a separate Desktop capability.
- Model inspection is opt-in. A compatible Maya adapter supplies exact object identity, bounds, units, outline, field definition, value and connections. For a mesh, the broker generates seven geometry views on a worker. A separately identified viewport image can accompany them. A batch run reports missing viewport pixels. Raw image bytes are excluded from the history index.
- On disconnect the host tracks endpoint replacement, invalidates the old grant and resumes read-only discovery. A replacement session starts empty. Text recovery requires an explicit action and the same host and agent. There is no automatic replay of previous writes, file permissions or attachments.

## Reproducible validation

Use the host SDK source lock, the matching Maya adapter and the desktop build with the `assistant-service` feature. Build a new kit with `tools/build_workspace.py --fetch --web-version 0.1.5 --output <new-zip>`. The SDK documentation describes local dependencies, installation, verification and rollback.

The Windows integration run rebuilt the kit from the remote source lock and from local clones. Both produced identical bytes. A real Maya 2022 batch process survived a broker restart and port change with its original full UUID. The old session could not submit a write. The next read obtained a different grant and returned an empty session list. In the new conversation, `hy-eval/hy4-flash` reported the 2 × 3 × 5 cm crate and the clearance connection to translateY. Both inspections completed and the saved scene, selection, undo state, time and cameras remained unchanged. Five verified gateway dispatches covered these two turns. The first streamed text arrived after 6.44 s and 6.59 s in this sample. The first release broker announced readiness after 2.31 s and the second after 0.39 s. Reauthentication after the second announcement took 94 ms. These timings describe a batch host with the standalone broker.

Windows local dictation was checked with a generated Mandarin WAV file. No microphone was used. The synthetic test covers the installed speech engine. It does not establish microphone availability or real recording quality. Native Unreal 4.18.3 compilation, loopback and companion lifecycle tests are separate from a live editor run. The [0.1.1 host acceptance](embedded-assistant-0.1.1.md) names the earlier native-panel results. They do not certify 0.1.5 or a sustained display frame rate.

## Development

Use `node scripts/vendor-conversation.mjs <dcc-assistant-checkout> --check` to check the portable transcript source. The Agent UI component lock under `try-auroraview/auroraview-agent-ui` records the shared upstream file. Change the upstream controls first. Synchronize both consumers, test the actual native bridges and rebuild the artifact pin together. Keep proposal-only behavior in [ADR 0009](adr/0009-scene-evidence-and-code-workspaces.md).
