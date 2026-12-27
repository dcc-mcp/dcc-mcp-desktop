# Isolated Runtime Deployment Pilot

This document records the architecture audit, shared interface contract, and PC8 isolated pilot for deploying independent DCC-MCP / AI assistant runtimes using relocatable VX-compatible environment bundles instead of per-frontend downloaders.

> Scope note: This pilot does **not** modify existing Desktop session/UI code, publish release artifacts, or replace `vx bundle` / `dcc-mcp-runtime`. Cloud/sandbox deployment and five-host rollouts remain unverified future stages.

## 1. Existing Contract Audit

| Component | Verified Existing Capabilities | Gaps / Constraints Relevant to This Pilot |
| --- | --- | --- |
| `dcc-mcp/dcc-mcp-runtime` (`main`) | `manifest.py` defines `SCHEMA_VERSION = "1"` `RuntimeManifest` / `AdapterManifest`; `handshake.py` provides `negotiate(..., core_version=...)`; `bootstrap.py` resolves `DCC_MCP_RUNTIME_ROOT`; `lifecycle.py` returns consent-gated `InstallPlan`; `launch.py` (`prepare_launch`) verifies a complete SHA-256 file inventory outside the staged root, rejects symlinks/reparse points and Core expansion placeholders, runs `-I -S -B` metadata probe, and emits `core_launch_plan` v1. | Contains no downloader, installer, activation, or process supervisor. Checked-in `runtime/manifest.json` has `runtime_sha256: null` and empty `adapters`. |
| `vx-org/vx` (`0.9.40` installed; `main` / PR `#1241`, `#1261`) | `vx bundle create/update/status/export/import/clean` and `vx env` already exist; PR `#1241` activates installed Rez bundles; PR `#1261` adds explicit custom schema-v1 Rez runtime sources isolated under `<provider>-rez-<hash>` store paths. | Source audit of `crates/vx-cli/src/commands/bundle.rs` (coordinated with sibling VX bundle work): `handle_create` reads `VxPaths::default().store_dir` rather than `#1261` `<provider>-rez-<hash>` paths; missing tools warn and continue while saving a manifest and returning `Ok`; `source` stores an absolute local path; `BundledTool` omits immutable build ID and SHA-256 digests. |
| `dcc-mcp/dcc-assistant-host` (`main`) | `bundle.py` pins the shared web ZIP and per-file SHA-256 `_ASSETS`; `installer.py` handles private directory ACLs, transactional staging, `.dcc-buddy.json` receipts, and rollback; `tools/check_environment.py` performs read-only offline diagnostics. | Host SDK owns panel/window lifecycle and local verification only; it does not package Python + CLI toolchains. |
| `dcc-mcp/dcc-mcp-desktop#282` | Scopes unified Discover/Installed/Updates management for Skills, Plugins, and MCP servers by reusing existing registries, installers, scoped authorization, and actual runtime readback/revocation. | Planning/triage only. Confirms we must not build a second per-host package manager or downloader. |

## 2. Shared Interface Contract (No Duplication)

Each layer keeps a single responsibility:

1. **VX (`vx bundle` / `vx.lock` / custom Rez sources)** owns tool fetching, locking, archive `export`/`import`, and immutable source/build identity (`<provider>-rez-<hash>`). We do **not** add a second downloader or reimplement `vx bundle`.
2. **`dcc-mcp-runtime`** owns schema-v1 `RuntimeManifest` / `AdapterManifest`, capability negotiation (`handshake.negotiate`), consent-gated `InstallPlan`, and `-I -S -B` pre-launch verification (`prepare_launch`).
3. **`dcc-assistant-host`** owns private ACL directory creation, transactional activation/rollback, web asset integrity, and offline read-only environment checks.
4. **Desktop / CLI / future host & cloud consumers** consume a verified, relocatable environment lock (`env-lock.json`, external `lock_sha256` receipt) and receive structured lifecycle receipts (`ready`, `tool_call`, `failed`, `exit`).

### Relocatable Environment Lock (`env-lock.json`, schema v1)

Stored **outside** the mutable/payload root (matching `dcc-mcp-runtime`'s staged-launch trust boundary):

- `schema_version`: `"1"`
- `env_id`: logical environment identifier (e.g. `pilot-env-a`)
- `platform`: `<os>-<arch>` (e.g. `windows-x86_64`)
- `runtime_manifest`: relative path to `dcc-mcp-runtime` schema-v1 `runtime/manifest.json`
- `tools`: map of tool name to `{ version, source_kind, build_id, entry_relpath, sha256 }` — relative paths and immutable identity only (no absolute host paths, no tokens/credentials)
- `entry`: `{ python_relpath, server_script_relpath }`
- `files`: complete relative-path -> lowercase SHA-256 inventory of every regular file in the root (symlinks and Windows reparse points are rejected)

### Structured Lifecycle Receipts

Every pilot command emits JSON receipts suitable for automated gating and UI recovery hints:

- `ready`: `{ event: "ready", env_id, root, platform, lock_sha256, python_version, python_prefix, tool_name, tool_version, isolated_env: true, mcp_server_info, tool_names }`
- `tool_call`: `{ event: "tool_call", env_id, tool_name, ok, result }`
- `failed`: `{ event: "failed", env_id, error_code, message, recoverable, recovery_hint }`
  - Defined error codes: `missing_asset`, `digest_mismatch`, `lock_digest_mismatch`, `inventory_mismatch`, `path_escape`, `link_rejected`, `platform_mismatch`, `launch_failed`, `protocol_error`
- `exit`: `{ event: "exit", env_id, exit_code, cleaned_up, other_envs_affected: false }`

## 3. Pilot Implementation & Non-Interference Guarantees

- Script: [`scripts/runtime/isolated_env_pilot.py`](../scripts/runtime/isolated_env_pilot.py) (Python 3.7+ stdlib only, zero third-party dependencies).
- Tests: [`scripts/tests/test_isolated_env_pilot.py`](../scripts/tests/test_isolated_env_pilot.py).
- **Minimal isolated candidate**: pins one CPython runtime + one Rust CLI tool (`fd`) + a harmless stdio MCP JSON-RPC 2.0 server (`runtime/mcp_echo_server.py`) exposing `env_probe`.
- **Sanitized process execution**: spawns the bundled interpreter with `-I -S -B` and a minimal environment containing only `SYSTEMROOT` (Windows DLL loader), `TEMP`/`TMP` (env-local), `VX_HOME` (env-local), `DCC_MCP_RUNTIME_ROOT` (env-local), and `PATH` pointing solely to the bundled tool directory. User `PATH`, browser profiles, subscriptions, tokens, and approvals are never read or modified.
- **No cross-environment impact**: each environment owns its own root, `VX_HOME`, lock file, and receipt directory. Closing or cleaning `env-a` leaves `env-b` intact and callable.

## 4. Verification Status & Rollout Boundary

Run the pilot test suite:

```sh
vx python -B -m unittest scripts/tests/test_isolated_env_pilot.py -v
```

Current rollout order:

1. **Completed in this pilot**: local Windows PC8 isolated two-env verification (`env-a` and `env-b` with distinct Python + `fd` versions), offline archive restore to a different path, real stdio MCP `initialize` / `tools/list` / `tools/call` invocation, structured `ready` / `tool_call` / `failed` / `exit` receipts, and negative recovery checks.
2. **Blocked on upstream VX bundle work**: switching from local staged store inputs to `vx bundle` once `vx bundle create` resolves `#1261` `<provider>-rez-<hash>` paths, fails on missing locked tools, and writes immutable SHA-256 digests without absolute host paths.
3. **Not yet tested**: Linux/macOS targets, Desktop UI integration (after `#282`), five DCC hosts, signed release artifacts, and cloud/sandbox deployment.
