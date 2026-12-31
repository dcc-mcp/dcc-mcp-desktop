# DCC Buddy (Desktop Workspace)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/branding/dcc-buddy-lockup-dark.svg">
  <img alt="DCC Buddy" src="public/branding/dcc-buddy-lockup-light.svg" width="360">
</picture>

[Website](https://dcc-mcp.github.io/) · [For Agents](https://dcc-mcp.github.io/agents) · [llms.txt](https://dcc-mcp.github.io/llms.txt) · [DCC-MCP Core](https://github.com/dcc-mcp/dcc-mcp-core) · [CLI (`dcc-mcp-cli`)](https://github.com/dcc-mcp/dcc-mcp-cli) · [Companion Daemon (`agent-buddy`)](https://github.com/dcc-mcp/agent-buddy) · [Shared Chat UI (`dcc-assistant`)](https://github.com/dcc-mcp/dcc-assistant)

Cross-platform desktop client for the `dcc-mcp` ecosystem (repository: `dcc-mcp-desktop`). Built with Tauri v2, React, TypeScript, and a Rust shell for tray behavior, local gateway lifecycle, and companion status integration with [`agent-buddy`](https://github.com/dcc-mcp/agent-buddy).

## Download

Download the latest multi-platform build from [GitHub Releases (Latest)](https://github.com/dcc-mcp/dcc-mcp-desktop/releases/latest) (`DCC Buddy vX.Y.Z`).

- **Windows (x64)**: NSIS installer (`*-setup.exe`, per-user) or MSI (`*_x64_en-US.msi`, managed deployment)
- **macOS**: Apple Silicon (`*_aarch64.dmg`) or Intel (`*_x64.dmg`)
- **Linux (x64)**: `*.AppImage` or `*.deb`

## Brand assets

Use the [offline host icon pack](docs/host-icons.md) to share the installed DCC, agent, model provider, product and tool marks with other authorized clients.

The [DCC-MCP artwork studio](https://github.com/dcc-mcp/artwork) supplies the DCC Buddy desktop and companion marks, three personal assistants and seven specialist skins. Builds use the local Studio 0.2.0-rc.1 files. Choose Xiao L, Xiao X, Xiao C or a specialist in Settings. The selection changes appearance only. A custom agent image takes priority.

During conversation, the three assistants show expressions for thinking, searching, running ordinary tools, speaking, waiting for approval, success and failure. Only live, identified MCP and CUA calls bring out their work pets. See [avatar behavior, host integration and sources](docs/assistant-appearance.md).

- [Desktop app tile](public/branding/dcc-mcp-desktop-mark.svg) for the installed application and [companion emblem](public/branding/dcc-buddy-app-icon.svg) for the quick panel.
- [Light web lockup](public/branding/dcc-buddy-lockup-light.svg) and [dark web lockup](public/branding/dcc-buddy-lockup-dark.svg) for product headers.
- [Social card](docs/assets/dcc-mcp-desktop-social.svg) for square social media posts.
- [Open the cross-platform brand kit](docs/brand/dcc-mcp-desktop-brand-kit.zip) (ZIP; select **Raw** on the file page to download) for Windows, macOS, Linux, web, mobile, and social media.

## Standard CLI setup

The [DCC MCP CLI](https://github.com/dcc-mcp/dcc-mcp-cli) is the standard way to discover, install, and enable a gateway session. Use the `dccmcp` command, or the `dcc-mcp-cli` compatibility command on older installations. Manual registration and direct REST calls are not the main path.

```bash
dccmcp doctor
dccmcp search --query "query the DCC scene" --dcc-type maya --output json
# Local search hits are already-loaded tools with a `slug`; call that slug directly.
dccmcp call <tool-slug> --json '{}'
```

Local search hits expose `slug` for already-loaded tools and `load_hint` for skill candidates; check each hit's `kind` / `requires_load_skill` and run `load_skill` for a skill candidate before calling its slug. A `next_step` field belongs to gateway search results, not local ones, so do not expect it on the local profile. `dccmcp list` lists live DCC instances from the local registry or selected gateway; those instance IDs are not the gateway agent session ID used for call attribution. Keep one task-scoped session ID with `--agent-session-id <id>` (written as `_meta.agent_context.session_id`) and use `--require-gateway` when collecting attributable call evidence. Desktop hosts the gateway in-process by default; the bundled `dccmcp` sidecar remains available for standalone adapter installation and `dcc-cua` component management, while the optional `DCC_MCP_DESKTOP_GATEWAY_MODE=sidecar` fallback launches the `dcc-mcp-server` sidecar.

## Development

This repository uses `vx` for toolchain management and `just` as the single task runner:

```powershell
vx setup
vx just dev
```

Run `vx just --list` to see all available tasks.

## Release scope

The first release is a Tauri v2 desktop shell around the real `dcc-mcp` gateway:

- In-process `dcc-mcp-sdk` gateway hosting, `DccControlPlane` local/remote instance and tool routing, and `MarketplaceService` catalog/install operations with zero per-click CLI subprocess spawning.
- Bundled `dcc-mcp-server` and `dccmcp` sidecars from independent Core and CLI releases, pinned by SHA-256 in `config/sidecars.json`, retained for standalone adapter installation (`dccmcp install`), `dcc-cua` component management, and optional `DCC_MCP_DESKTOP_GATEWAY_MODE=sidecar` fallback. The pinned `dcc-mcp-server` sidecar tracks Core `v0.22.2` or later; Core keeps Python 3.7 compatibility through that release.
- Rust-owned gateway lifecycle with start, stop, restart, readiness probe, bounded logs, and exit cleanup.
- An existing gateway on `127.0.0.1:9765` is adopted instead of being replaced.
- Typed Tauri commands and a real HTTP/SSE client using the core gateway routes.
- Main window, 380 × 540 tray quick panel, routing graph, and live call stream.
- Agent Canvas with persisted local Agent profiles, ACP local-process chat, HTTP/SSE stream chat, skill attachment, and DCC-MCP gateway context.
- Local Agent discovery for Codex, Claude Code, CodeBuddy, WorkBuddy, Gemini CLI, OpenCode, Cursor, Kimi CLI, Qwen Code, Goose, and Magpie. A WorkBuddy configuration is reported separately and does not imply that a local ACP runtime is available.
- OpenAPI Explorer backed by the real gateway `/v1/openapi.json` contract, with links to the existing `/admin` and `/docs` surfaces.
- External Console built as `external.html`, using the local Server as its only data source for health, DCC instances, calls, and OpenAPI routes.
- DCC inventory scanning and editable CueMesh prompts for host installation, bridge provisioning, and instance startup, with explicit dcc-cua component update checks.
- Windows NSIS/MSI, macOS DMG, and Linux AppImage/DEB release pipelines.
- The Personal Agent workspace chats through a CueMesh service that runs separately. The installers do not bundle it and the gateway features work without it. The Windows portable preview below includes `cuemesh.exe`.

Linux Desktop targets Ubuntu 22.04 x86-64 (glibc 2.35) and compatible newer systems. The bundle pins the Ubuntu 22.04 server and CLI assets from their respective official releases. Native packaging CI starts each executable on Ubuntu 22.04 and checks its version.

Official macOS DMGs are Developer ID signed, hardened, notarized, and stapled so they open under the default Gatekeeper policy. See [macOS Gatekeeper verification](docs/macos-gatekeeper.md) for checksum/signature verification commands and the workaround for older ad-hoc signed builds.

## Windows portable preview

For an opt-in preview of a reviewed DCC Buddy web release, see
[Stage the shared Assistant bundle](docs/testing/assistant-web-preview.md). It is
served by CueMesh; the native workbench remains the default.

Build a local preview with `vx just desktop-preview-windows <path-to-cuemesh.exe> <output-directory>`.
Extract the ZIP and open `Launch DCC Buddy.vbs`. This build starts a private
CueMesh gateway on loopback and offers local Claude Code, CodeBuddy and Codex
runtime templates, plus a separate WorkBuddy Enterprise connection. Install and sign in to a local runtime before chatting
with its Agent. The application can open even if no runtime is installed.
The CodeBuddy template uses `codebuddy --acp`. WorkBuddy Enterprise uses an
existing remote Agent session, configured separately in Agent settings. Its
runtime credentials stay in the local gateway process and must be re-entered
after restart. The connection supports text only, and its authentication is
verified when a message is sent; a real enterprise connection remains untested.
The launcher keeps its database and Agent configuration under the preview's local
app-data directory and reports startup errors in a dialog.

CodeBuddy and Codex expose model and thinking options when their runtimes support
them. These settings apply to the live CueMesh session and reset when its service
restarts. Both can inspect the selected DCC instance and propose supported Maya
or Blender operations; the user must approve each plan before CueMesh executes
it on the bound instance. A failed multi-step plan may leave completed edits in
place. Nuke Dot and NoOp creation is experimental and has been tested against a
fixture only. Codex and Claude accept reference images with a vision-capable
model; other local ACP image support is not yet confirmed. Voice input uses the
host WebView's speech recognition, with a Windows local dictation fallback when
available. It requires a microphone and a supported recognition provider.

For a Monica Agent, configure `CUEMESH_MONICA_URL`, `CUEMESH_MONICA_AGENT_ID`,
and, when required, `CUEMESH_MONICA_TOKEN` and `CUEMESH_MONICA_WORKSPACE` in the
launcher environment before starting the preview. The token is not written to
the generated Agent manifest. Monica streaming is fixture-verified; its deployed
SSE format must be checked against the target service.

### Local Agent workflow

Open **Agent 接入** to create a profile or select a detected local runtime. ACP profiles launch the configured local command and speak ACP v1 over stdio. Stream profiles use the configured HTTP/SSE endpoint. Selected skills are loaded from the local skill directories and attached to ACP system context. Enabling DCC-MCP adds the local gateway endpoint when the Agent advertises HTTP MCP support.

The first Windows executable can be built without bundling an installer:

```powershell
vx just desktop-smoke x86_64-pc-windows-msvc
```

The executable is written under `target/<triple>/release/` or the directory configured by `CARGO_TARGET_DIR`. The first build requires the Windows MSVC development environment and the WebView2 runtime.

### External Console

The external client is emitted as `dist/external.html`. Run the Vite server on a trusted network and point it at a gateway URL:

```powershell
npm run dev -- --host 0.0.0.0
# open /external.html, which uses the Vite /gateway proxy to 127.0.0.1:9765
# or pass an approved server URL with /external.html?gateway=https://gateway.example
```

The default gateway remains loopback-only. Enable the core gateway remote listener only behind an authenticated private route or reverse proxy. The external client does not start local Agents and does not read Desktop profile files. Local Agent discovery and ACP process sessions remain in **Agent 接入** inside Desktop.

The sidecar binaries are downloaded and verified by CI into `src-tauri/binaries/` before every desktop build. Local development can prepare them with the target-specific recipes listed by `vx just --list`.

For a Windows installer build, use the same target-specific sidecar staging step and produce both installer formats:

```powershell
vx just desktop-bundle x86_64-pc-windows-msvc nsis,msi
vx just verify-bundle win32 x86_64-pc-windows-msvc
```

The NSIS installer uses a per-user installation, while the MSI remains available for managed deployment. The main window keeps native Windows decorations and taskbar behavior, so minimizing the desktop app is handled by Windows instead of an in-app tray simulation.

Release automation signs updater artifacts with `TAURI_SIGNING_PRIVATE_KEY` and publishes `latest.json` with the release assets. The matching public key is embedded in the Tauri configuration. Keep the private key in the GitHub repository secret and set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` when the key is password protected.

Maintainers: write and visually preview the notes before merging the version PR ([English](release-notes/README.md) · [简体中文](release-notes/README.zh-CN.md) · [日本語](release-notes/README.ja-JP.md)). The Desktop updater and GitHub Release receive the same versioned Markdown.

Supported targets are `x86_64-pc-windows-msvc`, `aarch64-apple-darwin`, `x86_64-apple-darwin`, and `x86_64-unknown-linux-gnu`.

## Validation

```powershell
vx just test
vx just build
vx just lint
vx just check-versions
```

`vx just test-cuemesh-codebuddy <cuemesh-executable>` exercises a real local
CodeBuddy session, including model and thinking options.
`vx just test-cuemesh-codex <cuemesh-executable>` checks Codex options, their run
receipt and streamed reply.
`vx just test-cuemesh-claude <cuemesh-executable>` checks Claude run options and
a real streamed reply using the installed, signed-in Claude runtime.
`vx just test-cuemesh-image-scope <cuemesh-executable>` uses a controlled Codex
fixture and two simulated DCC instances to check image isolation and reuse.
On Windows, `vx just test-cuemesh-process-cleanup <cuemesh-executable>` verifies
isolated Agent process trees exit on cancellation and service shutdown, and that
the service can restart without terminating an unrelated process.
Run
`vx just test-cuemesh-replay <cuemesh-executable>` to start an isolated CueMesh
service with a controlled ACP fixture and verify streaming, replay after a
simulated history failure, explicit approval, and cancellation. This test does
not verify a real Agent login or the Desktop window.
`vx just test-cuemesh-podman <local-cuemesh-image>` starts an isolated remote-mode
CueMesh container, then exercises Desktop's native request layer against its
loopback-published port, including authentication, session creation, event
cursor reads and local-only connector restrictions. It removes only the test's
own container and volumes and never pulls an image. This is an HTTP loopback
fixture, not a Desktop UI, cross-machine TLS or live Agent test.
`vx just test-cuemesh-subagents <cuemesh-executable>` exercises isolated parent
and child sessions, streamed replies, continuation, result replay, duplicate
start prevention and cancellation using a synthetic Agent runtime.
`vx just test-preview-manifests <cuemesh-executable>` verifies fresh and legacy
preview manifest composition and starts an isolated CueMesh service. On Windows,
`vx just test-maya-gateway-isolated <mayapy-executable>` starts a disposable
standalone Maya and isolated gateway, then verifies a read-only scene query.
The target Maya Python must have a compatible DCC-MCP Maya adapter installed.
`vx just test-native-voice-windows` exercises local speech recognition using
synthetic audio, without recording a microphone. These fixture tests do not
replace real Desktop window or microphone acceptance.

Installer builds require the native WebKitGTK and packaging dependencies listed in `.github/workflows/release.yml`.
