# DCC MCP User-State Regression Checklist

Internal-only reference for release user-state regression on the assigned local runtime. Do not paste local paths, hostnames, secrets, Monica IDs, or raw webhook payloads into public GitHub text.

## When to use
- Autopilot: DCC MCP 发版用户态回归
- Triggered by `release.published` on `dcc-mcp-core` / `dcc-mcp-maya` / `dcc-mcp-blender` / `dcc-mcp-nuke`, or the bounded schedule fallback when a new published release is found

## Safety gate (before any host action)
1. Confirm which package/version triggered the run.
2. For each target DCC host: if the app is already open and may have unsaved user work, or the user is actively using it, record `NOT_RUN` / `blocked` and stop that host. Never force-quit, never close unrelated user processes, never save/overwrite user files, never install unrelated software just to test.

## Matrix
- `dcc-mcp-core` release: sample Maya, Blender, Nuke.
- Adapter release (`dcc-mcp-maya` / `dcc-mcp-blender` / `dcc-mcp-nuke`): deepen that host; still record core/CLI versions.
- Prefer the smallest read-only probes first.

## Per-host checks
1. Install / pair: confirm the expected package/version is what the host session will use.
2. Sidecar / service: adapter is registered and reachable for that host session.
3. Tool surface: `search` finds expected tools; `describe` returns usable schemas; `call` one cheap read-only tool succeeds.
4. Regression: at least one previously known tool still works on the same host.
5. Blender extra: load/signature style smoke (addon/load path) without mutating user scenes when unsafe.

## Evidence to write in the Monica issue
- Host rows: `PASS` / `FAIL` / `NOT_RUN`
- Version triple: core / adapter / CLI
- Compact next action
- Public-safe failure summary only

## Public GitHub issue (failures only, after dedupe)
- Search open and recent similar issues first.
- Create with local UTF-8 body file via `gh issue create --body-file` or `gh api -F body=@file.md`.
- Title/body tone: `Self-test after <package> <version>`
- English technical facts only. No Monica/PIP/THM/iOA/SH, local paths, internal hosts, UUIDs, or tokens.
- Do not comment on other people's issues unless separately authorized.
