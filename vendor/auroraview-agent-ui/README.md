# AuroraView Agent UI snapshot

This directory contains the MIT-licensed Agent UI source used by DCC-MCP
Desktop, copied from `auroraview/packages/auroraview-agent-ui` at the local
0.1.0 snapshot. The bundled desktop entry point exports the avatar, conversation,
and workspace components. `AgentMcpApp` is available separately through the
`./mcp-app` export and requires a separately installed `@mcp-ui/client`.
Desktop does not currently load this optional integration. Its upstream 7.1.1
dependency includes vulnerable Zod versions; do not enable it without updating
and validating the integration.

Update this snapshot deliberately when adopting upstream changes. Keep the
license and validate both the desktop build and any enabled optional integration.

## Compact activity slice

`AgentThread` accepts an optional, host-normalized `activities` array on each
message or pending turn. An activity must include a validated `status` and one
of these shapes:

- `{ kind: "tool", name, input?, output?, error? }`
- `{ kind: "command", command, cwd?, output?, error?, exitCode? }`
- `{ kind: "diff", path?, patch }`

All activities may also include `id`, `startedAt`, and `endedAt`. Use
`readAgentActivities` for untrusted data. Tool and command cards are compact by
default and expand to plain-text details. Diffs use a unified view with old/new
line numbers, bounded line loading, a visual truncation notice, and explicit
copy; patch content is rendered as text and is never injected as HTML.

Runtime messages can also carry a validated JSON fence. The canonical schema is
`auroraview.activity/v1`:

````markdown
```auroraview-command
{"schema":"auroraview.activity/v1","kind":"command","id":"run-tool-1","status":"completed","command":"npm test","output":"ok"}
```
````

Supported fence languages are `auroraview-tool`, `auroraview-command`,
`auroraview-diff`, and `auroraview-activity`. A malformed, oversized, or
unrecognized payload remains visible as ordinary Markdown. These cards are
read-only projections: approvals and stopping continue through the existing
structured approval UI and `AgentThread` callbacks. No second run, task, or
approval state is created in this layer.
