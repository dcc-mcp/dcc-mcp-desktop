# Agent session operations

Use the workbench API for functional tests and automation. The client calls the existing authenticated CueMesh session, policy, run and history endpoints. It does not expose a new production listener. The command does not require a desktop window, mouse, browser driver or screenshot.

## Checks

| Command | Scope | Model traffic |
| --- | --- | --- |
| `vx just test-agent-session` | Offline regression cases for session ownership, policy, approval, model and error handling | None |
| `vx just test-agent-session-live` | A private instance of the linked CueMesh server, local authenticated providers, the actual workbench store and an independent command process | Discovery and configuration only |
| `vx just test-agent-session-echo` | The same checks followed by one distinct random-marker turn per provider | Explicit opt-in, may consume quota |

Use the repository's normal desktop build prerequisites, installed sidecars and locked Node dependencies. The live recipes compile the desktop test target and run a single ignored test binary with its own temporary home, empty workspace, database and credentials for the test service. Provider login stays with the existing local provider installations. On Windows the native executable can be specified with `DCC_BUDDY_TEST_CODEX_BIN`. The standard provider override `WORKBUDDY_CODE_BIN` is honored. The checks never install a missing provider.

The live runner requires an unambiguous Flash option from the requested family on each side. It stops if either is missing. It checks the server identity, a moving scheduler heartbeat, both catalogs, an existing conversation, one new conversation, two independent drafts and both return visits. The restricted route accepts no run submissions by default. The optional echo test accepts only its fixed-format nonce and one submission per provider. It requires both a run result and the corresponding persisted assistant message. No retry or approval is automatic. A nonzero exit is a failed or blocked check. Progress goes to stderr and the final result is JSON.

The standard project checks do not require live credentials or billable calls. Keep live logs and recordings outside the project. Use a bound window and a continuous recording only for visual behavior or an explicitly authorized interaction that cannot be checked through an interface.

## Calling from an agent

`vx just agent-session` reads one JSON object from standard input and writes one result. Pass a credential through a protected input stream, never as a command argument. Obtain the loopback origin, instance ID and session identity from the operator-authorized connection. There is no fallback to a guessed port, last-used agent or another account.

All service operations take `origin`, `instanceId`, `token`, `sessionId`, `agentId` and `operation`. Use a local HTTP loopback origin with an explicit port. The result has either `ok: true` and a `result`, or `ok: false` and a stable `code`.

| Operation | Additional fields | Meaning |
| --- | --- | --- |
| `inspect` | None | Read the selected model, available choices, effort, scheduler, activity, service policy, native mode and pending approval references. |
| `restrict` | `expectedRevision`, plus `expectedMode` when a native mode is present | Request a bounded plan or read-only selection. Check the authenticated revision and read back the selection. |
| `submit` | `text`, `requestId`, `expectedModel`, `expectedRevision`, plus `expectedMode` for native mode | Submit one text turn to the exact session-managed destination. Use a fresh UUID per intent. The result identifies the accepted run. |
| `observe` | `runId` | Check the owning session and run, terminal state, pending approvals, reply, persistence and permission proof. |

A queue acknowledgement does not mean the provider received a message. Poll `observe` for that run ID. On `unknown_delivery`, inspect the original conversation before deciding whether to retry. Do not create a replacement chat or generate a new request ID to recover an uncertain submission. An approval ID is only an observation. The caller cannot approve a request through this interface.

Use the values returned by `inspect` for every mutation. A pending approval, active task, incomplete activity snapshot or unresolved previous run blocks changes and sends. A revoked policy, changed revision, mismatched model or ambiguous identity also stops the operation. Sending requires successive scheduler ticks on the expected instance.

`policy.verified` requires an effective execution receipt. A configured sandbox alone provides no execution proof. A local command adapter may expose a separate ACP `nativeMode` while the service policy remains unsupported. Pass its exact `current` value as `expectedMode`. The command only tightens the selection to an advertised `plan` or `read-only` mode and preserves either if already set. Automatic submission refuses edit or unrestricted modes. A confirmed native selection does not certify a sandbox.

The ACP endpoint has no atomic revision check. The client checks the owner and the current selection immediately before one write, verifies the reply and reads the selection back. Avoid concurrent writers. After an unconfirmed outcome, inspect the same session again. No operation approves tools, restores revoked grants or switches to another conversation.

## Client failures

The running workbench provides `window.__DCC_CONTRACT__.diagnostics(sinceSeq)` alongside its existing snapshot and invariants. This reads a bounded projection of the in-memory telemetry buffer. For an external process, opt into the existing `DCC_MCP_DESKTOP_STARTUP_LOG` before starting the application. Protect that local file like other diagnostic logs. The desktop forwards only a fixed category, process ID, timestamp, sequence and HTTP status for each incident. Repeated notifications are throttled and bounded.

With the same log setting, send the command a JSON object such as `{"operation":"diagnostics","pid":12345,"since":0}`. The PID selects one process and `since` is an exclusive Unix timestamp in milliseconds. Only validated incident records in the last 128 KiB are returned, up to 32. Ordinary startup log lines, paths, stack traces, prompts and tokens are excluded. An absent log is reported as unavailable. An empty incident list is not proof of process liveness.
