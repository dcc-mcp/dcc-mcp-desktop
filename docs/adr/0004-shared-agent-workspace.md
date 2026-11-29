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

The CueMesh conversation preview includes an Apps tab. Desktop uses the
official AppBridge in a separate lazy-loaded bundle. CueMesh resolves the
manifest-declared connection and returns session-bound tool and resource
information. Desktop serves a standalone loopback sandbox proxy and prompts
the user before a view can invoke tools on the originating connection.

The proxy uses an opaque inner frame with a restrictive CSP. This host
profile supports self-contained views. Conversation text does not supply
MCP App provenance.

See the [CueMesh MCP Apps contract](https://github.com/dcc-mcp/cuemesh/blob/feature/cuemesh-studio-workflows/docs/mcp-apps-contract.md)
for the API, sandbox handshake, and scope.

## References

- [AuroraView Agent UI](https://github.com/try-auroraview/auroraview-agent-ui)
- [Orca](https://github.com/stablyai/orca)
- [Plane license](https://github.com/makeplane/plane/blob/preview/LICENSE.txt)
- [MCP Apps host SDK](https://github.com/modelcontextprotocol/ext-apps)
