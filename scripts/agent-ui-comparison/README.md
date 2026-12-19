# Agent UI comparison harness

This folder is a disposable, dependency-neutral comparison surface for the same deterministic session events. It does not start Desktop, CueMesh, ACP, Blender, DeepSeek Harness, or any user process. It never captures a window and does not read credentials or application data.

## Run

From the repository root, using only the already-installed dependencies:

```powershell
node .\node_modules\vite\bin\vite.js --config .\scripts\agent-ui-comparison\vite.config.mjs
```

Open `http://127.0.0.1:4179`. Use **Replay stream** to exercise streaming, pause on approval, then approve or cancel. Toggle **Narrow dock** to verify the compact layout. The `?mode=aurora` and `?mode=elements` URLs open the two runnable surfaces directly. Every tab consumes the same `events.json` projection.

The narrow mode is a browser layout check, not a Blender dock acceptance test.
The `auroraview-blender` adapter has a native Blender sidebar panel registry and
main-thread scheduler, but its native panels draw Blender controls rather than
HTML. Its runtime reports `native_panel_embedding: false`; the separate Windows
floating WebView path is not verified in a real host. To render this shared
React view in a dock, AuroraView Core needs an offscreen frame and input
contract and the Blender adapter needs a corresponding GPU/region integration.
The adapter's existing scheduler, panel registration and WebView lifecycle
remain the host boundary. Neither that integration nor Blender 5.1.1 dock
streaming, tool-card and diff-card acceptance is established by this harness.

To verify and measure the production build without starting a server:

```powershell
vx just test-agent-ui-comparison
vx node .\scripts\agent-ui-comparison\audit.mjs
```

## What is real

| Surface | Implementation | Honest status |
| --- | --- | --- |
| AuroraView | Actual `AgentWorkspace` and `AgentThread` from the local AuroraView snapshot. Its own command/tool cards and bounded unified diff renderer are used. | Runnable |
| Composed slice | Actual `@assistant-ui/react 0.15.38` runtime/primitives and actual `@pierre/diffs 1.7.1` `PatchDiff`. The compact command/card shell is a source-adapted 21st.dev Agent Elements pattern. | Runnable; not the full upstream Agent Elements registry |
| DeepSeek Harness | The same event reducer is probed, while the upstream Web UI remains unmounted. | Blocked for a truthful standalone slice |

The DeepSeek package present on this machine includes source and compiled Web assets, but its browser entry constructs `AppWebEntry` and depends on server-injected modules plus a stream URL. Chat, tool, and approval packages declare Cordis lifecycle/context injection and client connection services. Those boundaries cannot be removed by copying a card component without misrepresenting the product, so this harness shows the exact contract probe and independent upstream commands instead.

## Same-event paths

`events.json` is the sole input. `model.mjs` projects it once into:

- streamed assistant text and a pending run;
- one completed command activity;
- one unified diff over a checked-in fixture file;
- one DCC presentation card;
- one approval request and host cancellation path;
- a terminal assistant summary.

The fixture is deliberately synthetic and labels itself as such. It is a reproducible test vector, not a claim of live CueMesh data. Replacing it with an actual normalized event recording is a bounded adapter task; no runtime or approval implementation lives in this harness.

## Dependency and license notes

- AuroraView Agent UI: MIT, consumed directly from `https://github.com/try-auroraview/auroraview-agent-ui` as a pinned release package (`@auroraview/agent-ui`). Both the obsolete `vendor/auroraview-agent-ui` snapshot and the former in-repository `try-auroraview/auroraview-agent-ui` mirror have been removed.
- assistant-ui: MIT, `0.15.38`, explicitly declared by the Desktop package.
- 21st.dev Agent Elements: MIT, shadcn-style registry rather than one npm package. A full `AgentChat` install requires missing `ai`, `@tabler/icons-react`, and `tailwind-merge` plus Tailwind v4/shadcn source. Only the visual/interaction slice needed for this comparison is adapted here.
- Pierre Diffs: Apache-2.0, `1.7.1`. It is currently present as a transitive dependency of `@lobehub/ui`, so this harness may import it only because the existing lockfile supplies it. Production adoption needs a direct dependency decision.
- `react-resizable-panels`: MIT, `4.27.0`, explicitly declared by the vendored AuroraView package.
- DeepSeek Harness: MIT. The observed global CLI was `@deepseek-ai/dsh 0.2.2-rc.5`; the installed package tree is large and the Web UI is plugin-host coupled. No integration is claimed.

See `source-audit.json` and `THIRD_PARTY_NOTICES.md` for source links and attribution.

The current recommendation is to keep AuroraView as the shared message runtime, adapt only compact card interaction patterns from Agent Elements, and treat Pierre as an explicit opt-in diff dependency. DeepSeek's UI should remain a separately hosted reference until its Cordis/RPC host boundary is intentionally adopted.

## Independent DeepSeek comparison

Use a separate checkout and port. Do not connect it to CueMesh or a user session while comparing UI components:

```powershell
git clone https://github.com/deepseek-ai/deepseek-harness.git _review_targets\deepseek-harness
Set-Location _review_targets\deepseek-harness
pnpm install
pnpm run build
pnpm dsh web --no-open --port 4181
```

This harness intentionally does not start that server. On PC8, an installed `dsh 0.2.2-rc.5` was separately started with an isolated `DSH_HOME`, a loopback port and `--no-open`; the service listened, but a direct unauthenticated HTTP request returned “dsh web authentication required”. No upstream UI or shared-event replay has been verified, so the third comparison is blocked, not passed.

For the installed CLI, the isolated startup check can be repeated with a new temporary profile:

```powershell
$env:DSH_HOME = Join-Path $env:TEMP ('dsh-comparison-' + [guid]::NewGuid().ToString('N'))
Remove-Item Env:DEEPSEEK_API_KEY, Env:OPENAI_API_KEY -ErrorAction SilentlyContinue
dsh web --host 127.0.0.1 --port 4181 --no-open
```

The command prints a private startup URL. Do not paste its authentication parameters into logs or messages. From another terminal, run `curl.exe -s -o NUL -w "%{http_code}\n" http://127.0.0.1:4181/` to check the unauthenticated response. The port must be free before starting; stop the test service after the check.

## Scope checks

- No root `package.json`, lockfile, application source, or user process is changed or started.
- No arbitrary HTML/script, network request, browser storage, credential, or secret path is used by the harness.
- On PC8, exact-window DCC-CUA snapshots were captured for AuroraView (`runtime=1.22.0`, PID 85740, HWND 12721256) and assistant-ui/Pierre (`runtime=1.22.0`, PID 7404, HWND 5583802). They show the final fixture with cards collapsed; they do not prove click, streaming, approval or cancellation in the window. Local evidence: `.cargo-target-msvc/isolated-ui-qa/comparison-aurora.png` and `comparison-elements.png`.
