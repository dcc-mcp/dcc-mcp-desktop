# Share the Agent workspace across Desktop and AuroraView

## Context

Desktop runs local ACP and HTTP/SSE profiles and connects to CueMesh sessions.
Both use a conversation renderer, a composer, and a resizable workspace.
CueMesh also supplies Agent identity, DCC targets, and session history.

## Decision

Use the MIT-licensed `@auroraview/agent-ui` workspace and thread for both
transports. Desktop adapts transport events to the shared props and keeps the
gateway, credentials, DCC approvals, and persisted profiles in the host.
CI builds the shared package from a pinned upstream revision. The npm registry
does not currently distribute this package.

Use Orca's side-by-side workspaces as a layout reference. Its desktop browser
uses Electron APIs, and Desktop uses Tauri and an isolated web preview. Use
Plane's search-and-detail interaction as a product reference. Its AGPL source
is outside the permissive dependency selection for this repository.

Read recorded cost and token usage from CueMesh and group it by Agent. Keep DCC
catalog discovery on the bundled `dccmcp marketplace search` contract and MCP
catalog discovery on CueMesh's registry proxy. Registry results are discovery
entries. CueMesh allows Desktop to toggle supported bindings already declared
for an Agent.

## MCP Apps

The shared package provides `AgentMcpApp`. An interactive App also requires
the originating MCP connection, a tool-result UI resource URI, a scoped
`resources/read` operation, and a sandbox proxy. The current CueMesh Desktop
integration exposes a server inventory and registry search. Its chat payload
does not provide the App resource and origin contract. When an upstream
runtime provides that contract, Desktop can wire the renderer into the
message extension slot. Until then, the workspace exposes MCP service
connections and registry discovery. Browser previews use a separate iframe
with an opaque origin and no Desktop IPC.

## References

- [AuroraView Agent UI](https://github.com/try-auroraview/auroraview-agent-ui)
- [Orca](https://github.com/stablyai/orca)
- [Plane license](https://github.com/makeplane/plane/blob/preview/LICENSE.txt)
- [MCP Apps host SDK](https://github.com/modelcontextprotocol/ext-apps)
