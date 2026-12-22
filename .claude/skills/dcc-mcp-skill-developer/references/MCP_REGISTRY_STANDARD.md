# Official MCP Registry Standard (Shared Developer Reference)

This reference is shared verbatim by the adapter-creation Skill and the
Skill-authoring Skill. Use it when an adapter must be registered in the official
MCP Registry at `registry.modelcontextprotocol.io`, when verifying a live
listing, or when deciding whether a badge may be added. It is a metadata and
registration contract, not a runtime feature.

## What the Registry is -- and is not

- The official MCP Registry is a public **metadata** catalog: it makes an MCP
  server **discoverable, verifiable, and installable**. It hosts metadata, not
  package artifacts.
- Registration does **not** improve runtime performance, and does **not** make
  other agents automatically discover or trust the server. Clients still need
  explicit configuration, an index, or a selected entry.
- It is **not runtime service discovery**. Keep the two mechanisms separate:
  - Runtime service discovery: gateway `FileRegistry` rows, `gateway://instances`,
    heartbeats, mDNS advertisement (`--advertise-mdns` / `--discover-mdns`), and
    relay rows. These locate live processes on a machine or LAN.
  - Public Registry metadata discovery: a published `server.json` queried through
    the Registry REST API. This describes a released server to clients.
  A live gateway instance is not a Registry entry, and a Registry entry does not
  create or route a live instance.

## Terms (use these consistently)

| Term | Meaning |
| --- | --- |
| `server.json` | The official manifest published to the Registry. |
| catalog / single source of truth | The one owner from which `server.json` is generated; never a hand-written copy. |
| registry name / namespace | Reverse-DNS name with exactly one `/`, e.g. `io.github.<org>/<name>`. |
| ownership marker | `mcp-name: <full-server-name>` in the PyPI package README. |
| publisher identity | GitHub Actions OIDC (`permissions: id-token: write`, `mcp-publisher login github-oidc`). |
| live listing | An entry returned by the Registry query API with response-level `_meta.isLatest: true`. |
| badge | A link to the live Registry entry, added only after a live listing. |

## Minimal entry: register, verify, badge

Use this as the smallest path after a new adapter is added.

1. **Update the single source of truth, never hand-write a copy.** Add a
   genuinely new public adapter to the project's adapter catalog / single source
   of truth and generate `server.json` from it; do not maintain a second,
   hand-written copy. `mcp-publisher init` produces a template;
   `mcp-publisher validate` checks it without publishing. A new adapter does not
   by itself create a new public Registry entry -- the Registry registers the MCP
   server (currently `io.github.dcc-mcp/dcc-mcp-core`), not each individual
   adapter.
2. **Name and versions.** Use the lowercase project namespace
   `io.github.dcc-mcp/<name>`; the schema requires exactly one `/` separating
   namespace from server name. Required fields are `name`, `description` (max
   100 characters) and `version`. `version` and `packages[0].version` must be
   **exact pins**, equal to each other; version ranges (`^1.2.3`, `~1.2.3`,
   `>=1.2.3`, `1.x`, `1.*`) are rejected by the official schema. Keep the Skill
   suite version out of these fields -- it is a separate version domain.
3. **Ownership and publisher identity.** For PyPI (`registryType: pypi`,
   `registryBaseUrl: https://pypi.org`) put the marker in the published package
   README, matching `name` exactly and followed by a boundary:

   ```markdown
   <!-- mcp-name: io.github.dcc-mcp/<name> -->
   ```

   An organization namespace requires a publisher that can prove the org role:
   use GitHub Actions OIDC with `permissions: id-token: write` and
   `mcp-publisher login github-oidc`. The interactive `mcp-publisher login github`
   device flow grants only a personal `io.github.<username>/*` namespace. Keep
   exactly one active publisher.
4. **Publish.** Use `mcp-publisher publish` (or the repository's release
   workflow). Publishing is **not** a pull request to the Registry repository:
   adding `server.json` there does not create a listing.
5. **Verify a live listing.** Query the Registry API and confirm `server.name`,
   `server.version`, and response-level `_meta.isLatest: true` / `status: active`:

   ```bash
   curl -sS "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.dcc-mcp%2F<name>&version=latest"
   curl -sS "https://registry.modelcontextprotocol.io/v0.1/servers/io.github.dcc-mcp%2F<name>/versions/<version>"
   ```

   `serverName` in the path form is URL-encoded (`/` becomes `%2F`); without
   `version=latest`, the list endpoint can also return superseded versions.
6. **Only then add the badge.** No badge without a live listing. A draft
   manifest, a merged PR, or a successful `mcp-publisher publish` line alone is
   not evidence of a queryable entry.

## Separate gates (never collapse these)

| Gate | What it proves |
| --- | --- |
| Inactive proposal / draft manifest | Documentation only; no Registry write. |
| Draft PR / merged PR | Repository change only; not registration. |
| Merge | Code accepted; not published. |
| Publish | `mcp-publisher publish` wrote a version to the Registry. |
| Cutover / publisher migration | A separate reviewed change; keep one active publisher. |
| OIDC, org-owner, protected-environment settings | Identity and permission gate; separate from code and publish. |
| Live query + badge | Verified listing, then a link to it. |

Do not let a checklist or a prompt imply that one of these satisfies another.

## Contract boundary (Skill authors)

- A Skill package (`SKILL.md`, `tools.yaml`, scripts) is **not** an MCP server.
  Publishing a Skill package to a marketplace or distribution channel is **not**
  MCP server registration and creates no official Registry entry.
- `mcp-name:` belongs in the PyPI package README, not in `SKILL.md`,
  `tools.yaml`, or Skill metadata.
- `server.json.repository` describes the **MCP server source code**; it is not a
  pointer to a Skills repository.
- `metadata.dcc-mcp.version` is a Skill package version; it is unrelated to
  `server.json.version` and must never be written into the manifest.
- Run `mcp-publisher validate` and the Registry query to verify an adapter's
  registration, not to validate a Skill package. Use `validate_skill_dir` or
  `dcc_mcp_core.validate_skill()` for Skill packages.

## Common errors

| Symptom | Cause / fix |
| --- | --- |
| `Registry validation failed for package` | Missing or mismatched `mcp-name:` marker in the package README. |
| `You do not have permission to publish this server` | Auth method does not match the namespace. An org namespace needs OIDC (or a PAT with `read:org`), not `login github`. |
| `Invalid or expired Registry JWT token` | Re-authenticate (`mcp-publisher login github`, or refresh the OIDC run). |
| Version rejected as a range | Replace `^`, `~`, `>=`, `1.x`, `1.*` with an exact pin. |
| `description` rejected | Keep it at 100 characters or fewer. |
| `mcp-name:` not matched | Ensure a boundary after the token; do not glue it to a trailing period. |
| A PR that adds `server.json` "publishes" nothing | Use `mcp-publisher publish` from the server's own project. |

## Acceptance checklist

- `server.json` is generated from one catalog / single source of truth; there is
  no hand-maintained duplicate.
- Name is the lowercase `io.github.dcc-mcp/<name>` namespace; `description` is at
  most 100 characters.
- `version` and `packages[0].version` are equal, exact pins; no ranges.
- The PyPI README carries a matching `mcp-name:` marker and `registryBaseUrl` is
  `https://pypi.org`.
- Publishing uses GitHub Actions OIDC (`id-token: write`) with exactly one active
  publisher.
- `mcp-publisher validate` passes before publish, and a live listing is confirmed
  through the query API (`isLatest: true`).
- The badge is added only after the live listing.
- Documentation makes no claim of performance gain, automatic discovery, or
  automatic trust.

## Official references

- [MCP Registry repository](https://github.com/modelcontextprotocol/registry)
- [Publishing quickstart](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/quickstart.mdx)
- [Authentication and namespaces](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/authentication.mdx)
- [GitHub Actions / OIDC publishing](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/github-actions.mdx)
- [Package types and ownership markers](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/package-types.mdx)
- [Versioning rules](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/versioning.mdx)
- [Official Registry server.json requirements](https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/server-json/official-registry-requirements.md)
- [Live API docs](https://registry.modelcontextprotocol.io/docs)
- Schema: `https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json`
