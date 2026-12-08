# Personal conversation browser verification

This standalone integration test compiles the **real** `MainWorkbench`, chat pane, composer, store, translations, stylesheet and artifact panel with the installed Vite version. It is not a screenshot of a substitute page. The fixtures replace runtime state and selected transport actions only. Nothing is published, sent, or run in a DCC application.

From the Desktop repository root, with its normal dependencies installed, supply a local Playwright package and a compatible installed Chromium channel (no install or download is performed by the runner):

```powershell
$env:PLAYWRIGHT_PACKAGE_DIR = (Resolve-Path ../dcc-assistant/node_modules/playwright).Path
$env:PLAYWRIGHT_CHANNEL = 'msedge'
$env:WORKBENCH_EVIDENCE_DIR = 'C:\path\to\evidence'  # optional; choose an output directory
node tests/personal-modes-browser/verify.mjs
```

If Playwright and its Chromium are already installed in this repo, omit the first two variables. An isolated headless Chromium process uses disposable browser contexts only. The test does not attach to a running browser, operating-system application, profile or port. There is no HTTP server: all bundle chunks, local logos, two tiny synthetic media files, static test HTML and a small allowlist of fixture-only artifact catalog responses are delivered by Playwright request interception at a reserved `.invalid` origin. All other requests fail. The 128×64 WebM is a generated one-second, silent geometric pattern. No source media, provider responses or operator data are included.

It checks fresh/remembered choices, live switching with an unsent draft, keyboard focus, subtle progress vs. typed public activity (and no private text in the DOM), image decoding, playable video metadata and retained video DOM identity, the artifact link and embedded artifact, control reachability, classified error announcements without raw provider text, and single-owner navigation on desktop and mobile. At wide and narrow widths, ordinary pointer clicks (never forced) open and filter the DCC picker, apply and restore a skin, open distinct model and effort controls without changing providers, and open/close the image dialog using its Close button and Escape. At an intermediate 900px width it also tests both drawers’ keyboard focus entry/return and the browser-only DCC dock layout. Clicking Stop captures the selected synthetic run ID at a no-network adapter; it does not test backend cancellation. The optional evidence output includes compact Chinese Simple/Coding pairs, separate English media pairs from the same mounted runs at each width, and CDP control inventories. Unexercised controls and untested native/live behavior are explicitly marked unknown. Browser evidence complements, not replaces, normal unit/build gates.
