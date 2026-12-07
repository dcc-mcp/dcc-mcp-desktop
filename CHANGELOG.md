# Changelog

All notable changes to `dcc-mcp-desktop` (**DCC Buddy**) are documented in this file.

## [0.1.1] - 2026-12-07

### Features

- Multi-platform Tauri v2 desktop control plane (`Windows x64`, `macOS Apple Silicon`, `macOS Intel`, `Linux x64`) with pinned `dcc-mcp-server`, `dccmcp`, and `dcc-buddy-daemon` sidecars.
- CueMesh single-port mobile HTTP workbench, Magpie-compatible interactive artifact viewer (`/mcp` + `/a/:id`), and 4G/5G outbound Cloud Relay reverse WebSocket tunnel.
- Signed in-app client auto-updater supporting Stable (`latest.json`) and Nightly (`latest-nightly.json`) release channels with background silent upgrade and lock-free sidecar shutdown.
