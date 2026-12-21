# dcc-mcp-desktop agent guide

This repository is the Tauri v2 desktop control plane for `dcc-mcp`.

## Working rules

- Keep the gateway contract aligned with `dcc-mcp-core`.
- Use the existing Magpie-inspired matte dark tokens. Avoid neon glow, purple-blue gradients, and decorative 3D effects.
- Keep DCC identity parameterized. Do not add Maya-only assumptions to shared code.
- Treat provisioning as a backup-first operation. Only remove entries owned by this application.
- Keep source code, identifiers, comments, and commit messages in English. User-facing UI copy may follow the product language defined in the PRD.
- Git commits use the format `<type>: <message>` and the repository identity required by the project owner.

## UI & Native-Surface Standards

- **Native WebView2 Airspace**: Native child WebView2 surfaces (`embedded_standard_browser`) always render above HTML DOM regardless of CSS `z-index`. Every modal, drawer, or popover that can overlap the right pane MUST either be included in `MainWorkbench`'s `overlayOccluding` predicate or call `useOverlayOcclusion(open)` from `src/lib/useOverlayOcclusion.ts`.
- **No Button Wrapping / Responsive Collapse**: Action pills and toolbar buttons MUST use `whitespace-nowrap shrink-0`; text containers inside flex rows MUST use `min-w-0 truncate`. Narrow toolbars collapse secondary actions into an overflow (`...`) menu rather than wrapping labels across lines.
- **First-Paint & Render Performance**: Lazy-load heavy modals/drawers via `React.lazy` + `<Suspense>`, isolate high-frequency animations (waveforms/timers) inside `React.memo` leaf components throttled to <= 20fps, and hydrate cold-start sidebar/agent state from bounded `localStorage` snapshots before live CueMesh sync completes.
- **Conversation motion**: Keep state-based React updates bounded. The shared DCC Buddy portrait samples its own atlas with the display clock, independent of React timers. Use the shared CSS activity indicator and semantic colour. Respect reduced motion. Show pets only during explicit running MCP or CUA calls for this session. Synchronize the reviewed source with `node scripts/vendor-conversation.mjs ../dcc-assistant` and verify with `--check`.
- **Single-Source Workspace Grouping**: CueMesh owns canonical session metadata (`project_dir`, `git_branch`, `worktree_path`, `pinned`, `archived`, `updated_at`); the desktop client owns view projections (`Group By: Time | Project | Status`, `Sort By`).
- **Continuous Drag / Range Controls (WebView2 & Chromium)**: Never rely solely on native `onChange` for `<input type="range">`, scrubbers, or track drags. Bind `onInput` + `onChange` together with `onPointerDown` / `onPointerMove` coordinate stepping (`getBoundingClientRect()`), render visible active-track progress + live tabular value readout, and verify real DOM value readback during automated or StageCut UI captures.
- **Narrow Rail Scrollbars, Trigger Separation & Multi-Breakpoint Bounds**: Any narrow vertical rail or column (`<= 140px`) MUST use `.dcc-scroll-none` or `.dcc-scroll-thin` (`overflow-x: hidden`) so thick Windows native scrollbars never clip icons or trigger horizontal scrolling. Dropdown/select triggers MUST separate label text (`min-w-0 flex-1 truncate`) and trailing chevrons (`shrink-0`) with explicit `gap-2`. Dialogs MUST cap dimensions within `calc(100vh - 32px)` / `calc(100vw - 24px)` and pass `scripts/ai-ui-audit.mjs --matrix` across AuroraView Dock (`380x860`), Compact Desktop (`1080x720`), and Standard Desktop (`1440x900`).

## Validation

Use the `vx` + `just` ecosystem as the single source of truth for local and CI tasks. Run `vx just validate` for the complete local gate. `vx.toml` declares tool versions only; all recipes live in the lowercase `justfile`.

### Local Autonomous Chaos Testing (Mandatory for Local Agent Dev)

Before committing non-trivial UI, routing, modal, or store changes locally, run our autonomous seeded chaos explorer against the built workbench (`dist/`):

- Standard local chaos sweep (45 autonomous steps, random seed, multi-viewport resize across 380/1080/1280/1440):
  `npm run test:chaos` (or `vx just test-chaos`)
- Deep fuzzing + partial/503 API fault-injection sweep (120 steps, catches missing null-guards and React Error #300 / ErrorBoundary triggers):
  `npm run test:chaos:deep` (or `vx just test-chaos 120 "" 0.08`)
- Replay any failing run deterministically with the printed seed:
  `node scripts/bombadil-chaos-verify.mjs --serve-dist --seed <SEED> --steps <STEP> --resize --fail-fast`
- When `@antithesishq/bombadil` is installed locally, you can also run the native LTL property suite via `--engine bombadil` against `tests/bombadil/workbench.spec.ts`.

### Deterministic Guardrails (Assay)

This repository ships a public-safe `assay.toml` (`loonghao/assaykit`) defining `secrets`, `local-paths`, `public-boundary`, `code-review`, and `en-comments` guardrails, the `WRAP-VX` toolchain wrapper rule, and path-triggered verification gates:

- Run `assay doctor --path .` before starting work to verify Git state, disk headroom, and toolchain presence.
- Run `assay guard --path . --staged --check-identity` before committing to block secrets, machine-local paths, non-English source comments, and common Rust/JS anti-patterns locally in milliseconds.
- Run `assay verify --path . --since-ref main --receipt .assay/receipt.json` to execute only the gates matching changed paths and generate a tamper-evident verification receipt bound to `HEAD` and the diff fingerprint.
- Keep machine-local overrides out of `assay.toml`; use `.assay.local.toml` (gitignored) or `~/.config/assay/policy.d/*.toml`. Agents can install the `assaykit` skill via `npx skills add loonghao/assaykit`.

### DCC test instance lifecycle

- Check the Core registry and local process inventory before starting a host. Reuse the exact registered instance or wait for a still-starting process to register.
- Run host validations in sequence by default. Keep two hosts only for a case that needs both, such as Maya A/B or a cross-host handoff. Use an explicit fresh-instance launch only for a test that requires a fresh process.
- A failed launch receipt or observation timeout is a reason to check process state before any retry. Record the owned fixture path, process start time, PID, HWND, and instance UUID when known.
- Close owned fixtures and previews on success, failure, or cancellation. Verify that their owned sidecars exit. Preserve pre-existing user windows and scenes.


