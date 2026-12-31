# Real Desktop Window & Scenario E2E Testing Architecture (#94, #95)

`dcc-mcp-desktop` uses a **two-tier automated UI verification strategy** so every PR receives fast deterministic checks while Windows CI and local developers can also exercise the real packaged Tauri shell, Tauri IPC, WebView2, and a real isolated CueMesh process.

---

## Tier 1 — Fast Headless `dist/` Smoke & Scenario Tier (All PRs, Linux/macOS/Windows)

Runs in headless Chromium via CDP against the built `dist/` bundle plus a deterministic local CueMesh HTTP/SSE fixture (`scripts/lib/e2e-fixture-server.mjs`):

```bash
# Existing AI-native UI audit + Bombadil chaos invariants
just test-ai-ui-audit .audit-output

# Deterministic core desktop E2E scenarios (send/stream, stop/cancel, approve/deny,
# workspace modes, live DCC viewport open/close) + fixed-size/theme visual baselines
just test-ui-scenarios .e2e-output

# Intentionally update visual screenshot baselines after approved UI changes
just test-ui-scenarios-update-baselines

# Legacy UI E2E suite (sidebar context menu, settings, QR pairing, Surface Bridge)
just test-ui-e2e .ui-e2e-output
```

See [Desktop Automation & Verification Contract](./desktop-automation-contract.md) for the shared offline/CI contract, expected structured receipts, refusal codes, and the CI vs. native-host/operator boundary.

---

## Tier 2 — Real Desktop Window Tier (`#94`)

### Windows (`x86_64-pc-windows-msvc`) — Live WebView2 CDP Bridge on Port `9333`

The Windows desktop build exposes a gated WebView2 remote debugging bridge on **`http://127.0.0.1:9333`** (`src-tauri/src/debug_bridge.rs`, `CDP_PORT = 9333`, injected directly into Tauri's `WindowConfig.additional_browser_args` in `src-tauri/src/window_frame.rs`). Debug builds enable it automatically (overridable via `DCC_MCP_CDP_PORT` or disabled with `DCC_MCP_CDP_PORT=0`); release builds keep it disabled unless explicitly enabled via Settings or `DCC_MCP_CDP_PORT`. Automated runs also set `DCC_MCP_DESKTOP_ISOLATED=1` so the desktop shell boots with an isolated temporary WebView2 profile and never interferes with an existing user session.

```bash
# Launch an isolated real CueMesh instance + isolated temp data directory +
# real dcc-mcp-desktop.exe on port 9333, run UI E2E checks, and clean up all processes
just test-ui-real-window

# Or specify an explicit executable and output directory:
node scripts/tests/desktop-real-window-e2e.mjs \
  --desktop src-tauri/target/debug/dcc-mcp-desktop.exe \
  --out .real-window-e2e
```

To attach `ui-e2e-automation.mjs` manually to an already-running Windows desktop instance:

```bash
node scripts/tests/ui-e2e-automation.mjs --cdp http://127.0.0.1:9333 --out .ui-e2e-live
```

In `--cdp` mode, checks that rely on mock-only state are **never skipped silently** — every skipped check is recorded in `report.json` with `status: "skipped"` and an explicit `reason`.

### Native Tray & Close-to-Tray Verification (`#95`, Windows + `dcc-cua`)

```bash
# Verifies all three close preferences (ask, minimize_to_tray, quit_app) against
# the real window using the bundled dcc-cua sidecar
just test-native-tray-close
```

---

## macOS & Linux WebDriver Evaluation (`#94`)

| Platform | Native Automation Transport | Feasibility & Decision |
| :--- | :--- | :--- |
| **Windows** | WebView2 CDP bridge (`127.0.0.1:9333`) + `dcc-cua` | **Wired & active in CI (`desktop-smoke` Windows).** Full access to DOM, accessibility tree, `window.__DCC_CONTRACT__`, screenshots, and real Tauri IPC with zero external WebDriver daemons. |
| **Linux** | `tauri-driver` + `WebKitWebDriver` (`webkit2gtk-driver`) under `xvfb-run` | **Feasible for scheduled/opt-in Linux verification.** Install `webkit2gtk-driver` and `cargo install tauri-driver`, then run under `xvfb-run -a tauri-driver` targeting `http://127.0.0.1:4444`. Not enabled on every PR because `webkit2gtk` inside headless Xvfb requires extra runner packages and cannot share the CDP protocol used on Windows; kept documented below for opt-in/scheduled runs. |
| **macOS** | `WKWebView` (no official Apple `tauri-driver` / WebDriver endpoint) | **Not feasible via `tauri-driver`.** Tauri v2 explicitly does not support `tauri-driver` on macOS because Apple's `WKWebView` does not expose a desktop WebDriver server for third-party app bundles. macOS PRs therefore rely on Tier 1 headless Chromium scenarios + `desktop-smoke` native Rust build & sidecar startup verification (`aarch64-apple-darwin`), plus `dcc-cua` native accessibility checks on real macOS hosts. |

### Reproducible Linux `tauri-driver` Command (Opt-In)

```bash
sudo apt-get install -y webkit2gtk-driver xvfb
cargo install tauri-driver --locked
xvfb-run -a tauri-driver --port 4444 &
# Point WebDriver client to http://127.0.0.1:4444 with tauri:options.application=<built binary>
```
