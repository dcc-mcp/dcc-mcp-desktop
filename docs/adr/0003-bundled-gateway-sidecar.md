# ADR 0003: Bundle and own the dcc-mcp gateway sidecar

## Status

Accepted

## Context

The desktop shell must provide a working gateway without requiring users to install `dcc-mcp-core` separately. The core project publishes standalone `dcc-mcp-server` and `dcc-mcp-cli` binaries for Windows, macOS, and Linux. The gateway daemon listens on `127.0.0.1:9765` by default and exposes admin APIs under `/admin/api/*`.

## Decision

Bundle the pinned core release binaries as Tauri external sidecars. The Rust shell owns the spawned `dcc-mcp-server gateway` process, keeps bounded stdout/stderr logs, and terminates it on application exit or explicit stop. If the well-known port is already occupied, the shell probes the public `gateway.current` identity from `/admin/api/health` (falling back to `/v1/debug/health`) and compares its PID, instance UUID, and port with the gateway row in the configured `services.json`. The shell adopts and labels shared-registry data only when both identities match. Release workflows verify each binary with the SHA-256 digest from the core GitHub release.

## Consequences

- A first-run user gets a local gateway without a separate installation step.
- Desktop releases must be rebuilt when the pinned core version changes.
- A reachable external gateway remains running and routable even when its registry directory is unknown or different; Desktop labels its data as externally sourced instead of merging it with the configured shared registry.
- A bundled sidecar is never treated as the owner of an unrelated gateway, and Desktop never terminates or rewrites an external gateway it did not spawn.
- Older gateway registry rows without a `sentinel_path` can still match because the gateway row itself is read from the configured registry directory. Gateway health payloads without complete PID and instance identity remain `unknown`.
- Signed installer credentials remain a deployment concern and do not change the process contract.
