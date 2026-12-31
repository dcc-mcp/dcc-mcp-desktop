# DCC Buddy host icon pack

Desktop and the embedded assistant install [Agent UI 0.8.1](https://www.npmjs.com/package/@auroraview/agent-ui/v/0.8.1)
and [Icons 0.1.1](https://www.npmjs.com/package/@auroraview/icons/v/0.1.1)
from npm. The assistant sync checks both lockfiles for matching versions, registry URLs
and SHA-512 integrity. Desktop owns the authorized vendor inventory. A client can consume the
same files through AuroraView, a native image loader or a static asset server.
Run the following after installing from the Desktop lockfile. Use a new
output directory outside the checkout.

```sh
vx node scripts/pack-host-icons.mjs <new-output-directory>
vx npm pack <new-output-directory> --ignore-scripts --pack-destination <artifact-directory>
vx node --test tests/host-icon-pack.test.mjs
```

The export is private. Keep the archive, its original notices and provider
licenses together. The package name is `@dcc-mcp/host-icons`. Its manifest
uses `auroraview.host-icons/v1`. Every entry has a namespace, canonical ID,
human label, aliases, relative file and SHA-256. The host verifies these
bytes before making them available. Icon identity is independent of process
selection, execution permissions and connection routing.

| Group | Maintained in Desktop |
| --- | --- |
| `dcc` | `config/dcc-catalog.json` and `public/dcc-logos/`. A shared workflow glyph or a monogram covers missing assets. |
| `agent` | `agentBrandMarks.ts`, including the approved Node.js and npm assets |
| `provider` | `modelBrandMarks` in `ModelProviderLogo.tsx` |
| `ui` | Released Studio SVGs and remaining Lucide imports. Equivalent toolbar names map to a single file. |
| `brand` | Released product symbols and extra local variants in `public/branding/` |

Use `createAgentHostIconResolver` from `@auroraview/icons/host` with
`AgentIconProvider` and `AgentHostIcon` from `@auroraview/icons/dynamic`.
The Agent UI equivalents are `@auroraview/agent-ui/icon-pack` and
`@auroraview/agent-ui/icons`. Desktop imports the catalog from
`@auroraview/agent-ui/icons-catalog` so the workspace and viewport load it once.
Clients without Agent UI can use `@auroraview/icons/catalog`.
After building the SDK, run
`node scripts/check-host-icon-pack.mjs <pack-directory>` from its root.
This checks the digests and aliases through both resolver implementations.

The production npm dependencies remain pinned to exact versions. The exporter
uses existing local inputs and requires no unpublished SDK, runtime session,
credential, or network fetch. Keep generated assets out of public SDK packages.

## Workspace integration

CueMeshView passes its current StudioPanel as the preview and supplies
`livePreview` settings to AgentWorkspace. The SDK promotes that panel, docks
chat, and handles pin and restore. Connection, agent and target changes
invalidate the prior layout. Subagent rails, approvals, errors and disconnected
views offer no promotion.

Chat, project and update controls import `@auroraview/agent-ui/surface-controls`.
The file adapter keeps line ranges and host permission checks local. Complete
explicit A2UI fences use the SDK's bounded renderer. Actions populate a draft
for review. The renderer receives no image authorization from a Markdown fence.

The viewport uses shared geometry, zoom, region mapping and capture budgets.
Desktop keeps its uniform capture grid for five to seven live sources because
the capture compositor requires equally sized cells.
