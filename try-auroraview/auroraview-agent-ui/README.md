# AuroraView Agent UI core

This directory is the in-repository source for the shared
`@auroraview/agent-ui` package. It contains the core conversation thread,
composer, streaming state, activity extension model, compact command/tool
cards, bounded unified diff preview, target/skill pickers, and workspace
layout used by DCC-MCP Desktop.

## Upstream relationship

This directory is the in-repository mirror of
`https://github.com/try-auroraview/auroraview-agent-ui`, selected by the Desktop
root `package.json` through:

```json
"@auroraview/agent-ui": "file:try-auroraview/auroraview-agent-ui"
```

The obsolete `vendor/auroraview-agent-ui` historical snapshot has been removed.
CueMesh continues to own the existing runtime contract.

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
