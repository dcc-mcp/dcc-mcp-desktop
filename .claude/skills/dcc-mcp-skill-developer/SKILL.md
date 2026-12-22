---
name: dcc-mcp-skill-developer
description: >-
  Infrastructure skill - guide agents through designing, implementing, testing,
  and reviewing DCC-MCP adapter skill packages for Maya, Blender, 3ds Max,
  Houdini, Photoshop, ZBrush, Unreal, Unity, and custom studio hosts. Use when
  adding or changing SKILL.md, tools.yaml, scripts, server wiring, or adapter
  skill taxonomy in dcc-mcp-* repositories. Not for driving a live DCC scene -
  use domain skills or dcc-cli-gateway for that.
license: MIT
compatibility: "dcc-mcp-core 0.17+, Python 3.7+"
allowed-tools: Bash Read Write Edit
metadata:
  dcc-mcp:
    dcc: python
    layer: infrastructure
    version: "1.0.0"
    search-hint: >-
      develop dcc-mcp skill, adapter skill authoring, tools.yaml, SKILL.md,
      Maya Blender 3ds Max, affinity, execution, stage taxonomy, gateway
    tags: "skill-authoring, adapter, maya, blender, 3dsmax, future-dcc"
    skill-reference-docs:
      - "references/*.md"
---

# DCC-MCP Skill Developer

Use this skill when you are changing or creating DCC-MCP adapter skill packages.
It distills patterns from dcc-mcp-maya, dcc-mcp-blender, and dcc-mcp-3dsmax
into a faster authoring loop.

## Fast Workflow

1. Classify the work: new host adapter, new domain skill, new infrastructure
   skill, or porting an existing skill to another DCC.
2. Read only the reference you need:
   - [ADAPTER_PATTERNS.md](references/ADAPTER_PATTERNS.md) for server and
     composition-root patterns.
   - [SKILL_AUTHORING_CHECKLIST.md](references/SKILL_AUTHORING_CHECKLIST.md)
     for SKILL.md, tools.yaml, and scripts.
   - [HOST_MATRIX.md](references/HOST_MATRIX.md) for Maya, Blender, 3ds Max,
     and future DCC differences.
   - [TESTING_MATRIX.md](references/TESTING_MATRIX.md) for unit, lint, gateway,
     E2E, and VRS coverage.
3. Prefer existing adapter helpers before adding new abstractions.
4. Keep DCC identity parameterized: `dcc_name`, `dcc_type`, environment prefixes,
   skill names, and search examples.
5. Make every tool declaration explicit: `source_file`, `execution`, `affinity`,
   safety annotations, and `timeout_hint_secs` for async tools.
6. Add tests at the lowest executable layer, then one discovery/load/call or
   gateway REST path when behavior crosses MCP or REST boundaries.

## Adapter Selection

- Use Maya patterns for mature stage taxonomy, main-thread dispatch,
  cancellation, resources, readiness, capability manifests, and strict skill
  linting.
- Use Blender patterns for a lean `DccServerBase` adapter scaffold and
  progressive loading helpers.
- Treat current 3ds Max skills as migration targets: preserve the pymxs domain
  logic, but modernize into nested `SKILL.md`, `tools.yaml`, and scripts.
- For future hosts, start from Blender's lean scaffold, then add Maya-style
  lifecycle hardening only when the host actually needs it.

## Non-Negotiables

- No top-level dcc-mcp extension keys in SKILL.md.
- No host API imports at module import time in skill scripts.
- No scene-touching tool without `affinity: main`.
- No `execution: async` without a realistic `timeout_hint_secs`.
- No new generic helper crate or module when core or an adapter-local owner
  already exists.
- No raw `execute_python` or `execute_mel` as the primary UX when a typed tool
  can exist.

## Registry Contract Boundary (Skill Authors)

A Skill package (`SKILL.md`, `tools.yaml`, scripts) is **not** an MCP server.
Publishing a Skill package to a marketplace or distribution channel is **not**
MCP server registration and creates no official Registry entry. When a task does
touch the official Registry, load the shared
[MCP_REGISTRY_STANDARD.md](references/MCP_REGISTRY_STANDARD.md) -- the same
reference used by the adapter-creation Skill -- for the terminology, verified
commands, common errors, and acceptance checklist.

**What a Skill author must not conflate**

- Do not put `mcp-name:`, `server.json`, `mcp-publisher` steps, or Registry badges
  into a Skill package as if they registered an MCP server. The `mcp-name:`
  ownership marker belongs in the PyPI package README of the server, not in
  `SKILL.md`, `tools.yaml`, or Skill metadata.
- `server.json.repository` points at the MCP server source code, not a Skills
  repository.
- `metadata.dcc-mcp.version` is a Skill package version; it is a separate version
  domain from `server.json.version` and must never be written into the manifest.
- Use `mcp-publisher validate` and the Registry query API to verify an adapter's
  registration, not to validate a Skill package. Use `validate_skill_dir` or
  `dcc_mcp_core.validate_skill()` for Skill packages.

**Copyable checks** (for the adapter's Registry entry, never for a Skill):

```bash
mcp-publisher validate
curl -sS "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.dcc-mcp%2F<name>&version=latest"
```

Only after that query returns a live listing (`_meta.isLatest: true`) may a badge
be added. Registration does not improve runtime performance and does not make all
agents automatically discover or trust the server; clients still need
configuration, an index, or explicit selection. Runtime service discovery
(gateway `FileRegistry`, `gateway://instances`, heartbeat, mDNS, relay) is a
different mechanism from public Registry metadata discovery.

**Non-negotiables:** never present Skill-package publishing as MCP server
registration; never put server-registration markers into a Skill package; never
claim a Registry listing before the query API returns one.
