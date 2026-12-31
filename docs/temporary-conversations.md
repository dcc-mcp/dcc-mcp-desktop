# Temporary text conversations

DCC Buddy on Windows offers **Add → Temporary chat** for a connected Codex model when the local desktop has enrolled exactly one native runtime for the active assistant. The previous composer keeps its draft. The temporary view starts empty.

The view sends plain text only after the native handshake succeeds. The regular session, task queue, project, attachments, approvals, search, voice, long-term memory, history and export flows never receive its text. The window displays reply text without interpreting Markdown or fetching links. Closing, hiding or reloading the main window clears the view. The conversation expires after 15 minutes without a message. Each view allows 32 turns and a maximum of 32 KiB per request.

The selected provider still receives requests and may retain them under its own policies. This feature does not hide network traffic or protect against screen recording, operating system diagnostics, clipboard history or a compromised host. The runtime can initialize support files and scratch databases. A normal close shuts down the child process and removes its temporary directory. Forced termination can prevent cleanup.

## Native contract

The trusted main WebView uses `TemporaryChat` in `src/api/temporaryConversation.ts`. Only the current managed loopback service is eligible. The `available` request checks local enrollment without starting a provider or allocating a thread. Opening the editor additionally checks the service PID and instance, the exact model in that assistant's catalog, and the native isolation receipt. The command rejects external endpoints and unknown fields. The client generates one opaque key per view.

| Action | Request fields | Reply |
| --- | --- | --- |
| `available` | `agent` | Matching agent and enrollment status. This cannot open a conversation. |
| `open` | `key`, `agent`, `model` | The same agent and model, with `memory`, `history` and `tools` all false |
| `send` | `key`, `sequence`, `text` | The same sequence and the final plain-text reply |
| `close` | `key` | An acknowledgement scoped to that key |

The first sequence is 1. At most one message may be in flight. A failed or ambiguous delivery ends the conversation. The client never retries a message or falls back to a normal thread. A new view starts an unrelated thread. The command is scoped to the main WebView. The public agent command has no temporary conversation listing, history or attachment operation.

The native process must confirm an ephemeral thread with no saved path, prior turns, inherited instructions, environment or runtime workspace roots. Long-term memory, memory import, hooks, telemetry, logging of prompt and reply text, shell access and web search are disabled. The provider must additionally attest to isolated tools, a read-only sandbox and disabled sandbox network access. Provider requests for actions terminate the channel.

Each room owns a temporary state directory. The native program initializes its database using an empty profile before starting the signed-in process. This avoids rebuilding an index of existing conversations in the private directory. Login stays with the provider. Each new room uses a different directory. No ordinary conversation or local credential is copied into it.

## Verification

The transport and component suites cover invalid acknowledgements, stale connections, double submissions, safe rendering, hidden windows, input method composition and expiry. Native tests check the receipt and ownership rules. The ignored `verify_empty_temporary_thread` test is opt-in. It expects an empty `CODEX_HOME`, an explicitly verified `DCC_BUDDY_TEST_CODEX_BIN`, and a registered `DCC_BUDDY_TEST_TEMPORARY_MODEL`. It never starts a turn. A no-generation check alone cannot certify reply delivery, provider retention or crash cleanup.
