# Personal Agent workspace and CueMesh capability boundaries

Status: accepted for the local preview. Last verified: 2026-12-01.

## Decision

The desktop opens to one Personal Agent conversation. The sidebar presents the
configured main Agent and its conversations; delegated work belongs to the
originating main conversation. A compact, optional side panel displays verified
subagent sessions and their actual status. Agent details, work history and DCC
previews are secondary views. Responses remain readable without opening them.

CueMesh owns Agent execution, sessions, skills, delegation and capability
declarations. The desktop is a host for conversation, status, user decisions
and controlled rendering. It must not infer connection, login, permissions or
tool availability from an installed executable or a configured URL alone.

The workspace keeps the existing application typeface and matte dark palette.
Brand and integration marks in the desktop use transparent assets. CueMesh's
mark identifies the gateway in settings, not the main conversation identity.

## Capability boundaries

| Capability | Contract and boundary |
| --- | --- |
| Conversations and options | Use CueMesh's session and event APIs. Show models and reasoning options only when the runtime advertises the applicable run or session option source. |
| Main Agent and delegation | Display only confirmed session relationships. A subagent is not a separate top-level Personal Agent. Unknown relationships remain unknown. |
| Change execution target | CueMesh can fork text history to another configured Agent in a new session. The old run remains with its original Agent. Attachments, DCC grants, approvals and runtime settings are not transferred. A fork is not an in-place runtime change. |
| Skill guidance | A runtime may advertise per-run Skill selection. Only IDs in CueMesh's `prompt_guidance` list may be selected; the separately returned Skill catalog supplies display labels. Skill guidance does not grant tool access. Automatic Skill routing is not implied. |
| Composer context | `$` searches the current Agent's permitted per-run Skill guidance, while `@` selects an instance from the current CueMesh DCC directory. A selected instance that disappears cannot be used to send. General application and foreground-window discovery require a separate CueMesh contract and are not inferred. |
| Structured UI | CueMesh `cuemesh.ui/v1` currently defines an approval component and text fallback. The desktop accepts only validated built-in components and uses the existing approval API. MCP Apps HTML is a separate, sandboxed protocol, not this no-script component contract. |
| Vault | CueMesh has no general system-backed vault contract for scoped secrets, grants, deletion and usage auditing. Do not store secret values in chat, browser storage, logs or an ordinary settings database. Payment requires provider tokens or an explicit external payment flow; never collect full card numbers or CVV. |
| WorkBuddy | Local Assistant is a text-submission connector, not a streaming chat or ACP account login. CueMesh may manage a dedicated local HTTP ACP runtime; only its `initialized` stage confirms ACP initialization and only a verified `session/new` confirms that login attempt. Its isolated account profile is discarded on daemon restart. The installed 5.12.1 stdio ACP entry exits before initialization because its bundled module is missing. The ACP login contract provides no browser URL; the desktop must not invent one. No ACP logout capability has been confirmed. |

Use [local runtime smoke checks](../testing/local-runtime-smoke.md) for repeatable
checks. A passing mock or container contract test does not prove a real Agent
login, microphone capture, remote TLS deployment or control of a live DCC scene.
