# AuroraView Agent UI core

This directory is the in-repository source for the shared
`@auroraview/agent-ui` package. It contains the core conversation thread,
composer, streaming state, activity extension model, compact command/tool
cards, bounded unified diff preview, target/skill pickers, and workspace
layout used by DCC-MCP Desktop.

## Relationship to the vendor snapshot

The source was copied from `vendor/auroraview-agent-ui` at the 0.1.0 Desktop
snapshot and keeps that package's public exports and production dependency
versions. The Desktop root `package.json` selects this directory through:

```json
"@auroraview/agent-ui": "file:try-auroraview/auroraview-agent-ui"
```

The vendor directory remains as a historical snapshot and is not the active
Desktop dependency. There are no symlinks or source references outside this
repository. CueMesh continues to own the existing runtime contract.

## Runtime contract

`AgentThread` renders committed messages and one active pending turn. The host
still owns the run/session IDs, streaming transport, cancellation, approvals,
and persistence. Activities are a read-only extension projected from existing
run data or validated `auroraview-*` JSON fences; they do not create a second
message runtime.

```tsx
import { AgentThread, AgentWorkspace } from "@auroraview/agent-ui";
import "@auroraview/agent-ui/styles.css";

<AgentWorkspace preset="dcc" history={history} preview={preview}>
  <AgentThread
    messages={messages}
    pending={pending}
    enabled={connected}
    onSend={sendMessage}
    onCancel={cancelRun}
  />
</AgentWorkspace>
```

The activity schema is `auroraview.activity/v1`. Its limits, allowlisted fence
languages, status validation, diff line bounding, and text-only rendering are
defined in `src/activity-model.ts` and `src/activity.tsx`.

## Validation

From the repository root, after installing the root dependencies, use the
project's task runner:

```powershell
vx just test-auroraview-agent-ui
```

The MCP App export remains optional and is not loaded by Desktop. It requires a
host-installed `@mcp-ui/client`, as documented by the existing vendor contract.
The package itself is MIT licensed.
