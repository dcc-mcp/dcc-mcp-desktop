# DCC Buddy first-use installation

This document defines the installation boundary used by the first-use flow.
The desktop owns discovery, allowlisted execution, and state mapping. The
shared Agent UI owns the installation panel and user-facing layout.

The panel is vendored from `try-auroraview/auroraview-agent-ui` commit
`43e74e510c6f7eaf77f2a8dea11d6fadc086d6c9`. The exact source files, MIT
license, and digests are stored in `src/vendor/agent-install-panel/SOURCE`.
Run `vx node scripts/vendor-agent-install-panel.mjs <checkout> --check` to
detect source drift before updating the pinned files.

## Product behavior

1. A native executable already found on the machine remains the preferred
   entrypoint. Existing configuration directories, login state, HOME, and
   product data directories are left untouched.
2. A missing supported CLI can be installed into the VX-managed store after an
   explicit user action. The desktop runs a fixed `vx install <tool>` recipe.
   User text never becomes a process argument.
3. After installation the desktop calls `vx which <tool>` (or `vx where codebuddy --json`) and stores the
   verified absolute executable path in the discovery projection (`scan_local_agents`)
   and on `AgentInstallPlan.managedExecutable` (so prerequisite runtimes such as
   `Node.js 22 + npm` remain recognized as installed without appearing as chat connectors).
   When seeding default manifests on startup without a native PATH binary, embedded CueMesh
   writes the YAML-quoted managed absolute entrypoint for `voxy-lead`, `codex`, and `codebuddy`.
   Existing manifests and global PATH are left untouched; an already-running CueMesh server
   does not hot-reload newly installed managed binaries in-place.
4. An existing native command wins over a same-name VX command. The projection
   records `PATH conflict preserved` and keeps the managed path available for
   an explicit future choice.
5. WorkBuddy, Cursor, and Google Antigravity have official guidance only in
   this version. CodeBuddy uses the verified VX npm package recipe.

## Managed recipes

| Product | Recipe | Scope |
| --- | --- | --- |
| Codex | `vx install codex` | VX managed |
| Claude Code | `vx install claude` | VX managed |
| GitHub Copilot CLI | `vx install copilot` | VX managed |
| Gemini CLI | `vx install gemini` | VX managed |
| OpenClaw | `vx install openclaw` | VX managed |
| OpenCode | `vx install opencode` | VX managed |
| Node.js 22 and npm | `vx install node@22` | VX managed |
| CodeBuddy | `vx install node@22` then `vx pkg install npm:@tencent-ai/codebuddy-code` | VX managed |

Node and npm stay inside the VX environment. The first-use flow does not run a
global npm installation and does not edit either the user or system PATH.

## State contract

`list_agent_install_plans` returns the fixed allowlist, official fallback
URLs, and any verified `managedExecutable` path for VX-managed recipes
(including prerequisite runtimes such as `node`). `install_agent_via_vx` returns
a bounded status, exit code, verification flag, and scope. It never returns
command output. `scan_local_agents` merges verified VX absolute entrypoints
for agent recipes into `managed_executable` and `preferred_executable` when no
native executable exists. `AssistantSetup` recognizes `managed_executable` and
`preferred_executable` as `needs_verification` (online) or `offline` (offline)
instead of `missing`, and `AgentCanvasView` passes that absolute path to the
ACP process while preserving arguments and standard input/output behavior.

The install result is considered ready only when `verifiedByVx` is true. A
successful process exit without a positive `vx which` readback remains an
unverified result and requires a refresh.

## Source and environment lock

Discovery never downloads VX. An explicit managed install first reuses a verified
managed copy or a matching local binary. On Windows x64, macOS arm64/x64 and
Linux x64 GNU, a missing or mismatched binary triggers a bounded download from
the official vx-org/vx release. Both the archive and the expected executable
must match their pinned digests before atomic publication. Other targets still
require a matching local binary. A failed download leaves local tools unchanged.

The local VX validation used version `0.9.38` with platform-specific SHA-256
digests verified per OS, architecture, and libc target in
`src-tauri/src/agent_install.rs` (for example, Windows x64 `vx.exe`:
`8778FB5E0C8B6C53F4BB3B8B82E0ED0ED5DF2F525A91DD72D688AEA1709C80B9`).
The implementation uses only the documented `vx install` and `vx which`
commands. A clean acceptance run must use a private VX root and a clean child
process environment. It must not alter the user's PATH or start a login flow.

Official fallback links are kept as direct vendor links in the allowlist. The
Cursor download page is `https://cursor.com/downloads`. Google Antigravity's
installation guide is `https://antigravity.google/docs/getting-started/?tab=ide`.
Codex information is `https://openai.com/codex/`.
