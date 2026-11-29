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

## Live DCC canvases

The Canvas tab discovers supported instances through CueMesh's DCC inventory.
Desktop requests `GET /api/v1/dcc/instances/{id}/canvas`. CueMesh verifies the
gateway receipt against the requested instance. For ComfyUI, the bundled
`dcc_mcp_sync` extension lets a user share the active editor graph from its
Extensions menu. The adapter supplies short-lived snapshots of node labels,
positions, dimensions, and links, including unsaved layout changes. Desktop
renders the snapshot as a read-only graph while its Canvas tab is visible.

Unreal Canvas in UE 5.9 Preview combines cards and frames, reusable
subcanvases, and an Agent panel whose context can include selected cards.
Its review actions are a useful reference for pairing an Agent conversation
with a canvas and an explicit approval step. [Epic Unreal Canvas overview](https://dev.epicgames.com/documentation/unreal-engine/unreal-canvas-overview-in-unreal-engine)

The installed Unreal Canvas Bridge hosts a web client at its configured URL.
The native Canvas graph client can fetch a document when given its Canvas ID.
Desktop live mirroring requires a verified active ID from the originating editor,
including subcanvas changes, and document revisions or snapshots for that ID.
The Canvas server URL provides the web entry point. Unreal Editor Tools and
level viewport captures are available through their own contracts. Live
mirroring remains pending until an editor integration can supply active
document identity and updates.

Validate Unreal in a running UE 5.9 project by opening a board, editing a
card, switching to a second board or subcanvas, and closing the surface.
Verify that Desktop follows the same instance and document throughout and
clears it when sharing ends.

## References

- [AuroraView Agent UI](https://github.com/try-auroraview/auroraview-agent-ui)
- [Orca](https://github.com/stablyai/orca)
- [Plane license](https://github.com/makeplane/plane/blob/preview/LICENSE.txt)
- [MCP Apps host SDK](https://github.com/modelcontextprotocol/ext-apps)
