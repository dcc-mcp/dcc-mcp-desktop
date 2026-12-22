---
name: dcc-mcp-creator
description: "Build or update a DCC-MCP adapter's server, tool contracts, packaging, and release validation."
license: MIT-0
compatibility: "dcc-mcp-core 0.17+, Python 3.7+"
allowed-tools: Bash Read Write Edit
metadata:
  dcc-mcp:
    dcc: python
    layer: infrastructure
    version: "0.17.31"  # x-release-please-version
    search-hint: >-
      create DCC MCP adapter, Nuke MCP, DccServerBase, HostExecutionBridge,
      dispatcher, readiness, resources, gateway, Blender, 3ds Max, Unreal,
      ZBrush, Houdini, Maya
    tags: "adapter-development, host-runtime, dispatcher, gateway, nuke, blender, 3dsmax, unreal, zbrush"
    skill-reference-docs:
      - "references/*.md"
  openclaw:
    homepage: https://github.com/loonghao/dcc-mcp-core/blob/main/skills/dcc-mcp-creator/SKILL.md
---

# DCC-MCP Creator

Use this skill when you are creating a new DCC-MCP adapter or modernizing an
existing adapter repository: server composition, host-thread dispatch,
sidecar/gateway wiring, readiness, resources, project state, diagnostics,
install lifecycle, or cross-DCC verification.

For individual skill packages (`SKILL.md`, `tools.yaml`, scripts, groups, and
skill taxonomy), load `dcc-mcp-skills-creator` instead.

## Fast Workflow

1. Classify the host integration:
   - Embedded Python host: Blender, 3ds Max Python, Houdini, Maya, Nuke.
   - External bridge host: ZBrush, Photoshop, Unity, custom tools.
   - Game/editor host with mixed Python or C++ bridge: Unreal, Unity.
2. Read the relevant reference:
   - [ADAPTER_WORKFLOW.md](references/ADAPTER_WORKFLOW.md) for the build path.
   - [HOST_PATTERN_MATRIX.md](references/HOST_PATTERN_MATRIX.md) for host-specific wiring.
   - [CORE_ESCALATION_CHECKLIST.md](references/CORE_ESCALATION_CHECKLIST.md) before adding adapter-local glue.
   - [TESTING_AND_RELEASE.md](references/TESTING_AND_RELEASE.md) before validating or publishing.
3. Start from `DccServerBase` + `DccServerOptions.from_env(...)`.
4. Route host API calls through `HostExecutionBridge`; do not hand-roll a second script executor.
5. Keep DCC identity data-driven: `dcc_name`, `server_name`, env-var prefix, skill names, and gateway metadata.
6. Use core helpers for skill discovery, `MinimalModeConfig`, project tools, resources, diagnostics, context snapshots, install lifecycle, and gateway failover before writing adapter-local wrappers.
7. When the adapter needs a lifecycle hook or metadata transform that core cannot express, open a focused core issue/RFC instead of parsing YAML or mutating private state in the adapter.
8. Add one executable smoke path: unit tests for construction plus either headless DCC, mock dispatcher MCP calls, or gateway REST replay.

## Example: New Nuke Adapter

When asked to create a Nuke MCP adapter, start by mapping the host lifecycle:
how Python is loaded, how the UI/main thread must be entered, what headless
mode is available, how plugins are installed, and which operations should be
bundled as default skills. Then scaffold the adapter around core primitives:

- `DccServerBase` for MCP/HTTP and skill catalog behavior.
- `DccServerOptions.from_env("NUKE")` or an adapter-specific equivalent for env-driven configuration.
- `HostExecutionBridge` plus a Nuke dispatcher for all Nuke API calls.
- Core project, readiness, resource, diagnostics, and gateway helpers before adapter-local glue.
- `dcc-mcp-skills-creator` for the first `nuke-*` skill packages.

## Non-Negotiables

- Do not touch a DCC API from a Tokio/HTTP worker thread.
- Do not parse or rewrite `SKILL.md`, `tools.yaml`, `groups.yaml`, or prompt/workflow files in adapter runtime code when core exposes a typed object or catalog API.
- Do not reach into `server._server` unless no public core API exists; if you must, file a core issue and keep the adapter shim small.
- Do not create Maya-only abstractions in shared core or adapter templates.
- Do not expose raw script execution as the primary user workflow when a typed skill can cover the task.
- Do not publish local paths, private machine names, or source-attribution markers in public issues or PR text.

## Official MCP Registry (Adapter Registration)

Registration is a **public metadata** contract, not a runtime feature. Use the
shared [MCP_REGISTRY_STANDARD.md](references/MCP_REGISTRY_STANDARD.md) for the
terminology, verified commands, gate table, common errors, and acceptance
checklist; both creator Skills use that same reference verbatim.

**Create / publish / post-publish checklist**

- **Create:** register a genuinely new public adapter in the project's adapter
  catalog / single source of truth and generate `server.json` from it -- never
  hand-write or maintain a second, duplicated copy. A new adapter does not by
  itself create a new public Registry entry -- the Registry registers the MCP
  server (`io.github.dcc-mcp/dcc-mcp-core`), not each adapter.
- **Publish:** keep the name in the lowercase `io.github.dcc-mcp/<name>`
  namespace; use exact, equal version pins for `version` and
  `packages[0].version`; put the matching `mcp-name:` marker in the PyPI package
  README; publish through the GitHub Actions OIDC publisher
  (`permissions: id-token: write`, `mcp-publisher login github-oidc`) with exactly
  one active publisher. Run `mcp-publisher validate` before publishing.
- **Post-publish:** query the Registry API and confirm a live listing
  (`_meta.isLatest: true`) before adding any badge. **No badge without a live
  listing.**

**Keep the gates separate.** An inactive proposal, a Draft PR, a merge, a
publish, a publisher cutover, and OIDC / org-owner / protected-environment
settings are distinct evidence gates; do not let one stand in for another, and do
not let a Skill prompt collapse them into a single "done" step.

**Keep the discovery models separate.** Runtime service discovery (gateway
`FileRegistry` rows, `gateway://instances`, heartbeat, mDNS advertisement, relay)
locates live processes; the public Registry is metadata discovery for a released
server. A Registry entry does not replace or speed up runtime discovery.

**Non-negotiables:** never hand-maintain a second `server.json`; never add a
badge before a live listing; never collapse the separate gates; never claim
registration improves performance or makes all agents automatically discover or
trust the server -- clients still need configuration, an index, or explicit
selection.
