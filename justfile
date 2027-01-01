set windows-shell := ["powershell.exe", "-NoLogo", "-Command"]
set shell := ["sh", "-cu"]

rust-runner := "vx node scripts/ci/verify-rust-toolchain.mjs"
native-target := if os_family() == "windows" { "x86_64-pc-windows-msvc" } else if os() == "macos" { arch() + "-apple-darwin" } else { "x86_64-unknown-linux-gnu" }

default:
    @just --list

toolchain-ci:
    vx just --version
    vx lock --check

install:
    vx node scripts/ci/npm-install.mjs
    vx node scripts/ci/node-env.mjs node node_modules/esbuild/install.js

dev: install
    {{ if os_family() == "windows" { "$env:RUSTUP_TOOLCHAIN = '1.98.0-x86_64-pc-windows-msvc'; " } else { "" } }}vx node scripts/ci/node-env.mjs npm run tauri dev

build-frontend: install
    vx node node_modules/typescript/bin/tsc -b
    vx node node_modules/vite/bin/vite.js build

# Bound Windows child processes to keep the Node 22 test runner's IPC stable on large workstations.
test-frontend: install
    vx node --test {{ if os_family() == "windows" { "--test-concurrency=4" } else { "" } }} tests/*.test.mjs
    vx node node_modules/vitest/vitest.mjs run
    vx node scripts/check-locales.mjs

# Run the full Vitest suite under V8 coverage and enforce the tracked per-file
# ratchet. A new file must meet the new-file floor; an existing file may improve
# but must not lose coverage on any metric.
test-coverage: install
    vx node node_modules/vitest/vitest.mjs run --coverage --no-cache
    vx node scripts/ci/check-coverage-ratchet.mjs

# Local-only platform baseline refresh. CI never rewrites these files.
coverage-baseline: install
    vx node node_modules/vitest/vitest.mjs run --coverage --no-cache
    vx node scripts/ci/check-coverage-ratchet.mjs --write-baseline

test-ai-ui-audit out=".audit-output": build-frontend
    vx node scripts/ai-ui-audit.mjs --serve-dist --fail-on-error --out "{{out}}"
    vx node scripts/bombadil-chaos-verify.mjs --serve-dist --ci --seed 20261217 --steps 30 --fault-rate 0.08 --out "{{out}}/bombadil-report.json"
    # Recorded regression: responsive layout and live-call retry overlap.
    vx node scripts/bombadil-chaos-verify.mjs --serve-dist --ci --seed 1062679136 --steps 7 --resize --fail-fast --out "{{out}}/bombadil-retry-regression.json"
    # Explore a fresh, reproducible schedule for each checked-out commit.
    vx node scripts/bombadil-chaos-verify.mjs --serve-dist --ci --seed-commit --steps 30 --resize --out "{{out}}/bombadil-commit-exploration.json"

# Local autonomous seeded chaos explorer (fresh seed every run, responsive resize + optional fault injection)
test-chaos steps="45" seed="" fault_rate="0": build-frontend
    vx node scripts/bombadil-chaos-verify.mjs --serve-dist --steps "{{steps}}" --resize --coverage-guided {{ if seed != "" { "--seed " + seed } else { "" } }} {{ if fault_rate != "0" { "--fault-rate " + fault_rate } else { "" } }}

# Synthetic CueMesh transport, real store transitions. No GUI or credentials.
test-workbench-chaos *args:
    vx node scripts/workbench-chaos.mjs {{args}}

test-assistant-web:
    vx python -B scripts/tests/test_stage_assistant_web.py

fetch-sidecars target:
    vx node scripts/ci/fetch-sidecars.mjs {{target}}

verify-static-sidecars target: (fetch-sidecars target)
    vx node scripts/ci/verify-static-sidecars.mjs {{target}}

fetch-sidecars-windows:
    just fetch-sidecars x86_64-pc-windows-msvc

fetch-sidecars-macos-arm64:
    just fetch-sidecars aarch64-apple-darwin

fetch-sidecars-macos-x64:
    just fetch-sidecars x86_64-apple-darwin

fetch-sidecars-linux:
    just fetch-sidecars x86_64-unknown-linux-gnu

check-versions:
    vx node scripts/ci/check-version.mjs

check-dcc-cua-contract:
    vx node scripts/ci/check-dcc-cua-contract.mjs --json

record-dcc-cua-stagecut pid window_id output duration_ms="12000":
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/ci/record-dcc-cua-stagecut.ps1 -ProcessId {{pid}} -WindowId {{window_id}} -Output "{{output}}" -DurationMs {{duration_ms}}

check-rust:
    vx cargo check --manifest-path src-tauri/Cargo.toml

fmt-check:
    vx cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check

clippy target="x86_64-unknown-linux-gnu":
    just fetch-sidecars {{target}}
    just build-voice-bridge {{target}}
    vx cargo clippy --manifest-path src-tauri/Cargo.toml --workspace --all-targets -- -D warnings

test-rust target="x86_64-unknown-linux-gnu":
    just fetch-sidecars {{target}}
    just build-voice-bridge {{target}}
    vx cargo test --manifest-path src-tauri/Cargo.toml --workspace -- --test-threads=1

test target="x86_64-unknown-linux-gnu": check-versions test-frontend (test-rust target)

test-gateway:
    vx node scripts/tests/gateway-smoke.mjs

test-maya-bound-live-diagnostics:
    vx node --test scripts/tests/maya-bound-live-diagnostics.test.mjs

test-gateway-headless: (fetch-sidecars "x86_64-pc-windows-msvc")
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/tests/gateway-headless-startup.ps1

test-versions target="x86_64-pc-windows-msvc":
    just fetch-sidecars {{target}}
    vx node scripts/tests/version-matrix.mjs {{target}}

test-dcc-lifecycle:
    vx node scripts/tests/dcc-lifecycle.mjs

test-maya-gateway-isolated maya_python: (fetch-sidecars "x86_64-pc-windows-msvc")
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/tests/maya-isolated-gateway-smoke.ps1 -MayaPython "{{maya_python}}" -GatewayExecutable "src-tauri/binaries/dcc-mcp-server-x86_64-pc-windows-msvc.exe" -CliExecutable "src-tauri/binaries/dccmcp-x86_64-pc-windows-msvc.exe"

test-blender-gateway-isolated blender: (fetch-sidecars "x86_64-pc-windows-msvc")
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/tests/blender-isolated-gateway-smoke.ps1 -BlenderExecutable "{{blender}}" -GatewayExecutable "src-tauri/binaries/dcc-mcp-server-x86_64-pc-windows-msvc.exe" -CliExecutable "src-tauri/binaries/dccmcp-x86_64-pc-windows-msvc.exe"

test-blender-cuemesh-isolated blender cuemesh: (fetch-sidecars "x86_64-pc-windows-msvc")
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/tests/blender-isolated-gateway-smoke.ps1 -BlenderExecutable "{{blender}}" -GatewayExecutable "src-tauri/binaries/dcc-mcp-server-x86_64-pc-windows-msvc.exe" -CliExecutable "src-tauri/binaries/dccmcp-x86_64-pc-windows-msvc.exe" -CueMeshExecutable "{{cuemesh}}"

test-cuemesh-codebuddy cuemesh:
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/tests/cuemesh-codebuddy-smoke.ps1 -CueMeshExecutable "{{cuemesh}}"

# Opt-in: exercise CodeBuddy session options without sending a prompt.
test-cuemesh-codebuddy-desktop-options cuemesh:
    vx node scripts/tests/cuemesh-desktop-agent-live.mjs "{{cuemesh}}" codebuddy-options

# Synthetic ACP notifications and explicit errors; never loads user hooks.
test-cuemesh-acp-hook-contract cuemesh:
    vx node scripts/tests/cuemesh-acp-hook-contract.mjs "{{cuemesh}}"

# Package a relocatable Node 22 controller. Only the build needs project dependencies.
build-agent-session out="dist-agent-session": install
    vx node scripts/ci/build-agent-session.mjs "{{out}}"

# Send a single authenticated, session-scoped JSON request via stdin.
agent-session:
    @vx node node_modules/vite-node/vite-node.mjs scripts/agent-session.ts

# A single authenticated connection for ordered, line-delimited agent requests.
agent-session-stream:
    @vx node node_modules/vite-node/vite-node.mjs scripts/agent-session.ts --stream

# Offline client contracts. The live variant requires authenticated local providers.
test-agent-session:
    vx node node_modules/vitest/vitest.mjs run src/api/agentSession.test.ts src/lib/clientHealth.test.ts src/windows/main/composer/runtimeConversation.test.ts src/windows/main/composer/runtimeDiscovery.test.ts src/stores/useWorkbenchStore.modelCompatibility.test.ts src/stores/projectThread.test.ts src/api/sessionPolicy.test.ts src/stores/useWorkbenchStore.assistantSwitch.test.ts src/windows/main/composer/useRuntimeRefresh.test.ts src/windows/main/cuemesh/client.policy.test.ts src/stores/sessionPolicyDispatch.test.ts src/stores/sessionChoice.test.ts src/api/cuemeshClient.modelPreferences.test.ts src/components/chat/EffortSlider.test.ts

# Keyboard-free activity rendering and local permission diagnostics.
test-agent-conversation: test-agent-session
    vx node node_modules/vitest/vitest.mjs run src/windows/main/ConversationDisplay.dom.test.tsx src/windows/main/ConversationDisplay.bridge.test.tsx src/windows/main/ConversationBehavior.test.ts src/components/chat/ActivityTraceDisclosure.test.ts src/windows/main/composer/ExecutionPolicyMenu.test.ts src/api/foregroundPolicyClient.test.ts src/lib/sessionActivity.test.ts src/stores/foregroundPolicy.test.ts src/lib/interfaceActionCatalog.test.ts
    vx node scripts/check-locales.mjs

# Real CueMesh HTTP, SSE, MCP and SQLite. No model, microphone or window.
test-agent-conversation-live cuemesh:
    vx node scripts/tests/run-conversation-contract.mjs "{{cuemesh}}"

# Build native prerequisites once per invocation, without reinstalling npm packages.
prepare-agent-native: (fetch-sidecars native-target)
    {{ rust-runner }} cargo build --locked --manifest-path src-tauri/Cargo.toml -p dcc-voice-bridge --bin dcc-voice-bridge --target {{native-target}} --release
    vx node scripts/ci/stage-voice-bridge.mjs {{native-target}}
    vx node node_modules/vite/bin/vite.js build

# No echoes. Each dependent recipe owns and cleans up its own service.
test-agent-automation cuemesh: test-agent-conversation (test-agent-conversation-live cuemesh) prepare-agent-native test-codebuddy-switch test-agent-session-live test-agent-session-drafts

# Explicit local installation check. No launcher is started or authorized.
[windows]
test-agent-launchers: prepare-agent-native
    {{ rust-runner }} cargo test --locked --manifest-path src-tauri/Cargo.toml --bin dcc-mcp-desktop -- --include-ignored cuemesh_host::desktop_engines::policy_program:: cuemesh_host::foreground_review:: --test-threads=1

test-agent-session-live:
    vx node scripts/tests/run-agent-contract.mjs

test-agent-session-drafts:
    vx node scripts/tests/run-agent-contract.mjs --drafts

# Check a separate local coding assistant through the production composer.
test-codebuddy-switch:
    vx node scripts/tests/run-agent-contract.mjs --codebuddy

test-codebuddy-switch-echo:
    vx node scripts/tests/run-agent-contract.mjs --codebuddy --echo

# Explicitly consume at most one short, tool-free echo per provider.
test-agent-session-echo:
    vx node scripts/tests/run-agent-contract.mjs --echo

test-cuemesh-codex cuemesh:
    vx node scripts/tests/cuemesh-codex-smoke.mjs "{{cuemesh}}"

# Opt-in: one isolated real Codex prompt through the Desktop view component.
test-cuemesh-codex-desktop-live cuemesh:
    vx node scripts/tests/cuemesh-desktop-agent-live.mjs "{{cuemesh}}" codex

# Opt-in: one isolated real Claude prompt through the Desktop view component.
test-cuemesh-claude-desktop-live cuemesh:
    vx node scripts/tests/cuemesh-desktop-agent-live.mjs "{{cuemesh}}" claude

test-cuemesh-claude cuemesh:
    vx node scripts/tests/cuemesh-claude-smoke.mjs "{{cuemesh}}"

test-cuemesh-process-cleanup cuemesh:
    vx python scripts/tests/cuemesh-process-cleanup.py "{{cuemesh}}"

test-cuemesh-workbuddy-config cuemesh:
    vx node scripts/tests/cuemesh-workbuddy-config-smoke.mjs "{{cuemesh}}"

test-cuemesh-workbuddy-local cuemesh:
    vx node scripts/tests/cuemesh-workbuddy-local-smoke.mjs "{{cuemesh}}"

test-cuemesh-workbuddy-readiness cuemesh:
    vx node scripts/tests/cuemesh-workbuddy-readiness.mjs "{{cuemesh}}"

# Opt-in: initializes only a test-owned runtime; does not initiate login.
test-cuemesh-workbuddy-desktop-initialize cuemesh:
    vx node scripts/tests/cuemesh-workbuddy-readiness.mjs "{{cuemesh}}" --initialize

# Opt-in: runs the actual settings component against a test-owned runtime without login.
test-cuemesh-workbuddy-settings-live cuemesh:
    vx node scripts/tests/cuemesh-workbuddy-readiness.mjs "{{cuemesh}}" --component

# Opt-in: requests and cancels an isolated official auth action; never opens a browser.
test-cuemesh-workbuddy-auth-component cuemesh:
    vx node scripts/tests/cuemesh-workbuddy-readiness.mjs "{{cuemesh}}" --component-auth

# Opt-in: starts only an isolated managed runtime; never opens the auth URL.
test-cuemesh-workbuddy-auth-action cuemesh:
    vx python scripts/tests/cuemesh-workbuddy-auth-action.py "{{cuemesh}}"

test-workbuddy-bundled-acp:
    vx node scripts/tests/workbuddy-acp-smoke.mjs

test-cuemesh-podman image:
    vx node scripts/tests/cuemesh-podman-desktop.mjs "{{image}}"

test-cuemesh-subagents cuemesh:
    vx node scripts/tests/cuemesh-subagents-desktop.mjs "{{cuemesh}}"

test-cuemesh-provider:
    vx node --test scripts/tests/cuemesh-provider-integration.test.mjs

test-agent-ui-comparison:
    vx node scripts/agent-ui-comparison/verify.mjs

test-auroraview-agent-ui:
    vx node --test tests/agent-ui-dependency.test.mjs tests/agent-ui-composer-availability.test.mjs tests/auroraview-agent-activity.test.mjs tests/cuemesh-skill-completion.test.mjs tests/cuemesh-target-button.test.mjs

test-cuemesh-main-plugin cuemesh:
    vx node scripts/tests/cuemesh-main-plugin-smoke.mjs "{{cuemesh}}"

test-cuemesh-replay cuemesh:
    vx node scripts/tests/cuemesh-replay-integration.mjs "{{cuemesh}}"

test-cuemesh-image-scope cuemesh:
    vx python scripts/tests/cuemesh-image-scope-fixture.py "{{cuemesh}}"

test-native-voice-windows:
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/tests/windows-native-voice-smoke.ps1

# Uses synthesized audio and a component renderer, not a microphone or Tauri window.
test-native-voice-component:
    vx node scripts/tests/windows-voice-component-live.mjs

test-native-voice-component-finish:
    vx node scripts/tests/windows-voice-component-live.mjs --finish

test-monica-manifest:
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/tests/monica-manifest-smoke.ps1

test-monica-integration cuemesh:
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/tests/monica-manifest-smoke.ps1 -CueMeshExecutable "{{cuemesh}}"

test-preview-manifests cuemesh:
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/tests/preview-manifests-smoke.ps1 -CueMeshExecutable "{{cuemesh}}"

test-preview-launcher-exit:
    powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/tests/preview-launcher-exit.ps1

test-desktop-crash-sidecar desktop cuemesh identifier:
    vx python scripts/tests/desktop-crash-sidecar.py "{{desktop}}" "{{cuemesh}}" "{{identifier}}"

test-preview-launcher-security:
    powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/tests/preview-launcher-security.ps1

test-ui-control:
    vx node scripts/tests/dcc-ui-control-smoke.mjs

# Use an explicitly bound disposable DCC Buddy window. No input or capture.
test-cua-lease-handoff pid hwnd runtime:
    vx node scripts/tests/cua-lease-handoff.mjs --pid "{{pid}}" --hwnd "{{hwnd}}" --runtime "{{runtime}}"

test-ui-e2e out="":
    vx node scripts/tests/ui-e2e-automation.mjs {{ if out != "" { "--out " + out } else { "" } }}

test-ui-scenarios out=".e2e-scenarios-output": build-frontend
    vx node scripts/tests/desktop-e2e-scenarios.mjs --visual-check --out "{{out}}"

test-ui-scenarios-update-baselines out=".e2e-scenarios-output": build-frontend
    vx node scripts/tests/desktop-e2e-scenarios.mjs --update-baselines --out "{{out}}"

test-ui-real-window out=".real-window-e2e":
    vx node scripts/tests/desktop-real-window-e2e.mjs --out "{{out}}"

test-native-tray-close out=".tray-e2e-output":
    vx node scripts/tests/native-tray-close-e2e.mjs --out "{{out}}"

test-sidecars-1to1 target="x86_64-pc-windows-msvc": (verify-static-sidecars target)
    vx node scripts/ci/smoke-sidecars.mjs {{target}}

test-packaged-1to1 screenshot="": (verify-static-sidecars "x86_64-pc-windows-msvc")
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/tests/packaged-1to1-e2e.ps1 -ScreenshotOutputPath "{{screenshot}}"

lint target="x86_64-unknown-linux-gnu": fmt-check (clippy target)

build: build-frontend check-rust

validate target="x86_64-unknown-linux-gnu": check-versions check-dcc-cua-contract test-assistant-web test-maya-bound-live-diagnostics build-frontend fmt-check (clippy target) test-frontend (test-rust target) check-rust

desktop-smoke target: install (verify-static-sidecars target)
    {{ if os_family() == "windows" { "$env:RUSTUP_TOOLCHAIN = '1.98.0-x86_64-pc-windows-msvc'; " } else { "" } }}just build-voice-bridge {{target}}
    {{ if os_family() == "windows" { "$env:RUSTUP_TOOLCHAIN = '1.98.0-x86_64-pc-windows-msvc'; " } else { "" } }}vx node scripts/ci/node-env.mjs node node_modules/@tauri-apps/cli/tauri.js build --target {{target}} --no-bundle

build-voice-bridge target:
    vx cargo build --manifest-path src-tauri/Cargo.toml -p dcc-voice-bridge --bin dcc-voice-bridge --target {{target}} --release
    vx node scripts/ci/stage-voice-bridge.mjs {{target}}

desktop-bundle target bundles: install (verify-static-sidecars target)
    {{ if os_family() == "windows" { "$env:RUSTUP_TOOLCHAIN = '1.98.0-x86_64-pc-windows-msvc'; " } else { "" } }}just build-voice-bridge {{target}}
    {{ if os_family() == "windows" { "$env:RUSTUP_TOOLCHAIN = '1.98.0-x86_64-pc-windows-msvc'; " } else { "" } }}vx node scripts/ci/node-env.mjs node node_modules/@tauri-apps/cli/tauri.js build --target {{target}} --bundles {{bundles}}

desktop-preview-windows cuemesh output: install (fetch-sidecars "x86_64-pc-windows-msvc") (build-voice-bridge "x86_64-pc-windows-msvc")
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/windows/build-preview.ps1 -CueMeshExecutable "{{cuemesh}}" -OutputDirectory "{{output}}"

# Keeps the shared release on CueMesh's HTTP origin, not inside the Tauri webview.
desktop-preview-windows-assistant cuemesh output archive sha256: install (fetch-sidecars "x86_64-pc-windows-msvc") (build-voice-bridge "x86_64-pc-windows-msvc")
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/windows/build-preview.ps1 -CueMeshExecutable "{{cuemesh}}" -OutputDirectory "{{output}}" -AssistantWebArchive "{{archive}}" -AssistantWebSha256 "{{sha256}}"

verify-bundle platform target="":
    vx node scripts/ci/verify-bundle.mjs {{platform}} {{target}}

# Verify a built macOS bundle passes codesign, stapling and Gatekeeper (macOS only).
verify-macos-gatekeeper bundle_dir="" identifier="dev.dcc-mcp.desktop":
    vx node scripts/ci/verify-macos-gatekeeper.mjs "{{bundle_dir}}" "{{identifier}}"

contract-check: check-versions
    @vx just --list
    @vx node scripts/ci/check-repo-contract.mjs
